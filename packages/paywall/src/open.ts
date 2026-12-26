import {
  askToPay, BadMessage, DATA_MAX, DATA_TYPES, dataAnswer, GAVE, type KeyList, type Message, memo as memoShape, type Payment, paymentPayload, RESPONSE, readPresented, SIGNATURE, STEPS, type Store, sha256, toHeader, verify, type X402Quote,
} from '@axp/core'; // biome-ignore format: one list
import { type Address, BadPayment, isNumberOf, mustMatch, type ReadPayment, readPayment } from '@axp/solana';
import type { Taking } from './beside.ts';
import type { Quoted } from './shelf.ts';

export type State = 'quoted' | 'claimed' | 'settling' | 'settled' | 'unknown' | 'closed';
interface Open extends Quoted {
  state: State;
  resourceId: string;
  offerId: string;
  at: number;
  /** The one payment this open may take. Saved before the first call to anyone else. */
  claim?: { hash: string; wire: string; accessHash: string; at: number };
  /** The payment service asked for the same payment once more. */
  repeat?: 'may' | 'did';
  accessHash?: string;
  paid?: { tx: string; at: number; receipt: string };
  /** When this program itself answered an assistant with the data. */
  gave?: number;
  why?: string;
}
export type Settled = { is: 'paid'; tx: string } | { is: 'pending'; tx?: string } | { is: 'unclear' };
export interface Outside {
  now(): number;
  /** Wakes this object up later, also after a crash. */
  alarm(at: number): void;
  keys(): Promise<KeyList>;
  quote(o: { resourceId: string; offerId: string; openId: string }): Promise<Quoted | string>;
  receipt(sale: Message<'sale'>): Promise<string>;
  gave(o: Pick<Message<'gave'>, 'openId' | 'contentHash' | 'at'>): Promise<string>;
  /** The price of an open that has not begun here. The sponsor's signer asks for it before it signs. */
  noted(o: { resourceId: string; offerId: string; openId: string }): Promise<Quoted | undefined>;
  /** Both throw when the payment service gave no usable answer. */
  verify(payload: unknown, q: X402Quote): Promise<boolean>;
  settle(payload: unknown, q: X402Quote): Promise<Settled>;
  /** What kind of data this is, or null if there is none. Quick, also for large data. */
  kind(contentHash: string): Promise<string | null>;
  load(contentHash: string): Promise<{ body: Uint8Array; type: string } | null>;
  /** Did the payment with this number really go through, as far as this site can tell? */
  landed(tx: string): Promise<boolean>;
  /** The same without anybody's word, right after the payment was sent. It needs two Solana nodes that agree. */
  confirmed(tx: string): Promise<boolean>;
  /** How long each step took of an answer that this program gave itself. Only for the publisher's own log. */
  timed?(openId: string, steps: Record<string, number>): void;
}
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A link can be used until the end of the second day after it was made, so up to three days. One more, to be sure. */
const KEEP = 96 * HOUR;
export const ACCESS = 'x-axp-access';
export const ASK = 'x-axp-ask';
export const FINAL = 'x-axp-final';
export const RECEIPT = 'x-axp-receipt';

const say = (status: number, state: string, more: Record<string, string> = {}) =>
  Response.json({ state }, { status, headers: { 'cache-control': 'no-store', ...more } });

/**
 * One paid open of one page. It takes one payment, once, and gives what was quoted.
 * Everything is written down before it is acted on, so a crash at any moment leaves a state that is true.
 */
export class PaidOpen {
  readonly #store: Store;
  readonly #out: Outside;
  readonly #siteId: string;
  #working: Promise<void> | undefined;
  #began = 0;
  #steps: Record<string, number> = {};
  constructor(store: Store, siteId: string, out: Outside) {
    this.#store = store;
    this.#siteId = siteId;
    this.#out = out;
  }
  #get = () => this.#store.get<Open>('open');
  #put(o: Open): Open {
    this.#store.put('open', o);
    return o;
  }

  #past(step: string) {
    this.#steps[step] = this.#out.now() - this.#began;
  }

  async handle(url: string, ids: { resourceId: string; offerId: string; openId: string }, headers: Headers): Promise<Response> {
    const held = this.#get();
    if (held && (held.resourceId !== ids.resourceId || held.offerId !== ids.offerId)) return say(404, 'unknown');
    let ask: Message<'ask'> | undefined;
    const signed = headers.get(ASK);
    const access = headers.get(ACCESS);
    try {
      if (signed) {
        ask = await verify(
          'ask',
          signed,
          await this.#out.keys(),
          { siteId: this.#siteId, openId: ids.openId },
          Math.floor(this.#out.now() / 1000),
        );
        if (ask.resourceId !== ids.resourceId || ask.offerId !== ids.offerId) return say(403, 'refused');
      }
      const final = headers.get(FINAL);
      if (final && held) await this.#decide(final, ids.openId);
    } catch (error) {
      // Whoever has the token of a paid open gets the data, whatever went wrong here: a late key list, or no key list at all. An error that
      // comes from another object has lost its class, so its kind must not decide this.
      if (access === null) {
        if (error instanceof BadMessage) return say(403, 'refused');
        throw error;
      }
    }

    if (access !== null) return this.#again(access, ids.openId);
    if (!this.#get()) {
      // Only AXP can begin an open: with its question for the price, or with its payment, if the answer that carried it got lost.
      if (ask?.act !== 'quote' && !(ask?.act === 'pay' && headers.get(SIGNATURE) !== null)) {
        const q = signed || headers.get(SIGNATURE) !== null ? undefined : await this.#out.noted(ids);
        return q ? say(402, 'quoted', { 'payment-required': askToPay(url, q.quote) }) : say(404, 'unknown'); // nothing is saved for it
      }
      const q = await this.#out.quote(ids);
      if (typeof q === 'string') return say(410, q);
      // Before anybody signs a payment for it, and only here: what was paid for is handed over, whatever we sell by then. The data itself is read and compared before money moves: AXP waits only three seconds for a price.
      if (!DATA_TYPES.includes((await this.#out.kind(q.contentHash)) ?? '')) return say(410, 'no_data');
      if (!this.#get()) {
        const { resourceId, offerId } = ids;
        this.#put({ state: 'quoted', resourceId, offerId, at: this.#out.now(), ...q });
        this.#out.alarm(this.#out.now() + MINUTE);
      }
    }
    if (headers.get(SIGNATURE) !== null) {
      if (ask?.act !== 'pay') return say(403, 'refused');
      let wire: string;
      try {
        wire = readPresented(headers);
      } catch {
        return say(400, 'unreadable');
      }
      return this.#pay(url, ids.openId, wire, ask);
    }

    const o = this.#get() as Open;
    if (o.state === 'quoted') return say(402, 'quoted', { 'payment-required': askToPay(url, o.quote) });
    if (o.state === 'settled') return say(409, 'already_paid');
    return o.state === 'closed' ? say(410, 'closed') : say(409, 'pending');
  }

  /**
   * The payment came with AXP's answer to a visit here, and the assistant waits for our page. The same rules as for a payment
   * that AXP brings itself. Null: not confirmed in time. Then the work goes on, and AXP comes for the data.
   */
  async take(url: string, o: Taking, p: Payment, until: number): Promise<{ body: string; type: string } | null> {
    const { openId, resourceId, offerId, quoted } = o;
    const about = { siteId: this.#siteId, openId };
    const ask = await verify('ask', p.ask, await this.#out.keys(), about, Math.floor(this.#out.now() / 1000));
    if (p.openId !== openId || ask.act !== 'pay' || ask.resourceId !== resourceId || ask.offerId !== offerId)
      throw new BadMessage('about something else');
    const held = this.#get();
    if (!held) {
      this.#put({ state: 'quoted', resourceId, offerId, at: this.#out.now(), ...quoted });
      this.#out.alarm(this.#out.now() + MINUTE);
    } else if (held.resourceId !== resourceId || held.offerId !== offerId) throw new BadMessage('about something else');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), Math.max(until - this.#out.now(), 0));
    });
    const paying = this.#pay(url, openId, p.wire, ask);
    paying.catch(() => {}); // nobody may be listening any more when it fails
    const r = await Promise.race([paying, late]).finally(() => clearTimeout(timer));
    this.#out.timed?.(openId, this.#steps);
    if (r?.status !== 200) return null;
    const type = r.headers.get('content-type') ?? '';
    const page = dataAnswer(p, { body: new Uint8Array(await r.arrayBuffer()), type, disclosure: p.disclosure }, p.receipt);
    if (typeof page.body !== 'string' || this.#out.now() >= until) return null;
    return { body: page.body, type: page.type };
  }
  /** The page is on its way to an assistant that still waited. Only the Worker knows that: this object goes on when it has hung up. */
  answered(): void {
    const o = this.#get();
    if (o?.state === 'settled' && o.gave === undefined) this.#put({ ...o, gave: this.#out.now() });
  }

  async #pay(url: string, openId: string, wire: string, ask: Message<'ask'> & { act: 'pay' }): Promise<Response> {
    let p: ReadPayment;
    try {
      p = await readPayment(wire);
    } catch {
      return say(400, 'unreadable'); // not a payment, so it cannot use up this open
    }
    if (p.hash !== ask.paymentHash) return say(403, 'refused');
    const o = this.#get() as Open;
    if (o.state === 'closed') return say(410, 'closed');
    if (o.claim ? o.claim.hash !== p.hash || o.claim.accessHash !== ask.accessHash : o.state !== 'quoted') return say(409, 'other_payment');
    if (o.state === 'settled') return this.#inTime(o, openId);
    if (o.state === 'quoted') {
      try {
        if (this.#out.now() >= o.at + MINUTE) throw new BadPayment('too late');
        const { quote: q } = o;
        mustMatch(p, {
          payTo: q.payTo as Address, mint: q.asset as Address, amount: BigInt(q.amount), memo: q.extra.memo, feePayer: q.extra.feePayer as Address, vault: null,
        }); // biome-ignore format: one row
      } catch (error) {
        this.#put({ ...o, state: 'closed', why: (error as Error).message });
        return say(410, 'closed');
      }
      const claim = { hash: p.hash, wire, accessHash: ask.accessHash, at: this.#out.now() };
      this.#put({ ...o, state: 'claimed', accessHash: ask.accessHash, claim });
    } else if (!this.#working && !(o.state === 'claimed' || (o.state === 'unknown' && o.repeat === 'may'))) return say(202, 'pending');
    // The same payment by a second way, while the first is at work: both wait for one result.

    if (!this.#working) {
      this.#began = this.#out.now();
      this.#steps = {};
    }
    this.#working ??= this.#settle(url, openId).finally(() => {
      this.#working = undefined;
    });
    await this.#working;
    const now = this.#get() as Open;
    const r =
      now.state === 'settled'
        ? await this.#data(now, openId)
        : now.state === 'closed'
          ? say(410, 'closed')
          : now.state === 'claimed'
            ? say(503, 'try_again')
            : say(202, 'pending');
    this.#past('done');
    r.headers.set(
      STEPS,
      Object.entries(this.#steps)
        .map(([name, ms]) => `${name}=${ms}`)
        .join(','),
    );
    return r;
  }

  async #settle(url: string, openId: string): Promise<void> {
    let o = this.#get() as Open;
    const claim = o.claim as NonNullable<Open['claim']>;
    const payload = paymentPayload(url, o.quote, claim.wire);
    if (o.state === 'claimed') {
      try {
        const loading = this.#load(o.contentHash).catch(() => null); // looked for while the payment is checked: the reader is waiting
        const good = await this.#out.verify(payload, o.quote);
        this.#past('checked');
        if ((this.#get() as Open).state !== 'claimed') return; // closed or decided while we asked
        if (!good) return void this.#put({ ...(this.#get() as Open), state: 'closed', why: 'payment service refused it' });
        if (!(await loading)) return; // never take money for data we cannot give
        this.#past('loaded');
      } catch {
        return; // nothing was sent, so the same payment may be tried again
      }
      o = this.#get() as Open;
      if (o.state !== 'claimed') return;
    }
    const { repeat, ...rest } = o;
    this.#put({ ...rest, state: 'settling', ...(repeat ? { repeat: 'did' } : {}) });
    // From here on the money may move, whatever anybody answers.
    const r = await this.#out.settle(payload, o.quote).catch((): Settled => ({ is: 'unclear' }));
    this.#past('settled');
    if (r.is === 'paid') return this.#paid(openId, r.tx, claim.hash);
    // "Pending" means sent and not yet confirmed. If it names the transaction, two Solana nodes can say what the service didn't wait for.
    const { wire } = claim;
    if (r.is === 'pending' && r.tx && (await isNumberOf(r.tx, wire)) && (await this.#out.confirmed(r.tx).catch(() => false))) {
      this.#past('confirmed');
      return this.#paid(openId, r.tx, claim.hash);
    }
    const now = this.#get() as Open;
    if (now.state === 'settling') this.#put({ ...now, state: 'unknown', ...(r.is === 'pending' && !now.repeat ? { repeat: 'may' } : {}) });
  }

  async #paid(openId: string, tx: string, paymentHash: string): Promise<void> {
    const o = this.#get() as Open;
    if (o.paid) return;
    const at = this.#out.now();
    const { quote: q } = o;
    const receipt = await this.#out.receipt({
      v: 1, openId, siteId: this.#siteId, resourceId: o.resourceId, offerId: o.offerId, contentHash: o.contentHash, amountAtomic: q.amount, asset: q.asset,
      network: q.network, payTo: q.payTo, memo: q.extra.memo, paymentHash, tx, paidAt: Math.floor(at / 1000),
    }); // biome-ignore format: one message
    const now = this.#get() as Open;
    if (!now.paid) this.#put({ ...now, state: 'settled', paid: { tx, at, receipt } });
  }

  /**
   * AXP's signed word on what the chain shows about this payment. "Paid" counts in any state, but a thief inside AXP must not get data with it.
   * So it needs the number of the one payment that came here, and `landed`: a payment that failed on chain has such a number too.
   * "Cannot land" never undoes a payment.
   */
  async #decide(jws: string, openId: string): Promise<void> {
    const f = await verify('final', jws, await this.#out.keys(), { openId }, Math.floor(this.#out.now() / 1000));
    const o = this.#get() as Open;
    if (memoShape.parse(f.memo) !== o.quote.extra.memo) throw new BadMessage('about another payment');
    if (f.result === 'paid') {
      if (o.paid) return;
      let why = '';
      if (!o.claim || !(await isNumberOf(f.tx, o.claim.wire))) why = 'no such payment came here';
      else if (!(await this.#out.landed(f.tx))) why = 'not shown to have landed';
      if (o.claim && !why) return this.#paid(openId, f.tx, o.claim.hash);
      console.error(JSON.stringify({ at: 'paywall', open: openId, what: 'AXP says paid', why }));
      throw new BadMessage(why);
    }
    if (!(this.#get() as Open).paid) this.#put({ ...(this.#get() as Open), state: 'closed', why: 'cannot land' });
  }

  async #again(token: string, openId: string): Promise<Response> {
    const hash = await sha256(token);
    const o = this.#get();
    if (!o || o.state === 'quoted' || o.accessHash !== hash) return say(404, 'unknown');
    if (o.state === 'closed') return say(410, 'closed');
    if (!o.paid) return say(202, 'pending');
    return this.#inTime(o, openId);
  }
  /** Paid data comes again for an hour, whether somebody brings the token or the payment. */
  #inTime = async (o: Open, openId: string): Promise<Response> =>
    this.#out.now() < (o.paid as NonNullable<Open['paid']>).at + HOUR ? this.#data(o, openId) : say(410, 'over');

  async #load(contentHash: string) {
    const data = await this.#out.load(contentHash);
    return data && data.body.length <= DATA_MAX && (await sha256(data.body)) === contentHash ? data : null;
  }
  async #data(o: Open, openId: string): Promise<Response> {
    const data = await this.#load(o.contentHash).catch(() => null);
    const { tx, receipt } = o.paid as NonNullable<Open['paid']>;
    if (!data) return say(503, 'paid_data_missing');
    const gave: Record<string, string> = {};
    // Only AXP's receipt waits for this word, never the data. "later": there is one, and AXP should ask again.
    if (o.gave !== undefined)
      gave[GAVE] = await this.#out.gave({ openId, contentHash: o.contentHash, at: Math.floor(o.gave / 1000) }).catch(() => 'later');
    return new Response(data.body as Uint8Array<ArrayBuffer>, {
      headers: {
        'content-type': data.type, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', [RECEIPT]: receipt, ...gave,
        [RESPONSE]: toHeader({ success: true, transaction: tx, network: o.quote.network, amount: o.quote.amount }),
      },
    }); // biome-ignore format: one answer
  }

  /** Until when somebody could still get the data of this open. Without a claim no payment came, and none can be found later. */
  needed(): number {
    const o = this.#get();
    if (!o || (o.state === 'closed' && !o.claim)) return 0;
    return o.paid ? o.paid.at + HOUR : o.at + KEEP;
  }

  /** Rings first a minute after the quote, and sets itself again until this open can change no more by waiting. */
  wake(): void {
    const o = this.#get();
    if (!o) return;
    if (o.state === 'quoted' || o.state === 'claimed') {
      const end = (o.claim?.at ?? o.at) + MINUTE;
      if (this.#out.now() < end) this.#out.alarm(end);
      else this.#put({ ...o, state: 'closed', why: 'too late' });
    }
    if (o.state !== 'settling') return;
    if (this.#working) this.#out.alarm(this.#out.now() + MINUTE);
    else this.#put({ ...o, state: 'unknown' });
  }
}
