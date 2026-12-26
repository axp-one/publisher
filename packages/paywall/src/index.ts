import { DurableObject } from 'cloudflare:workers';
import {
  ANSWER_HEADERS,
  BACK_TO,
  DATA_TYPES,
  fitsOnPage,
  type KeyList,
  LONG,
  type Message,
  ownKey,
  type PageAtAxp,
  type Payment,
  pagesAnswer,
  type Store,
  sha256,
  solanaAddress,
  VERSION,
} from '@axp/core';
import { readCapped } from '@axp/solana';
import { type Beside, Prices, type Taking } from './beside.ts';
import { dataPage, isDataPage } from './data-page.ts';
import { facilitator, type Remembered } from './facilitator.ts';
import type { Data } from './live.ts';
import { bothSayLanded, nodesOf, oneSaysLanded } from './nodes.ts';
import { PaidOpen } from './open.ts';
import { FRONT, ownAddress, PAGES, placeOf } from './own.ts';
import { answerLink, page, SHOWN } from './page.ts';
import { type Quoted, Shelf } from './shelf.ts';

export { Book, Desk } from './desk.ts';

/** Which data stands on which page: { page id: fingerprint }. `rev` counts up, so that an older list which arrives late changes nothing. */
interface ForSale {
  rev: number;
  pages: Record<string, string>;
  /** Those that are fetched from the publisher's site for each open. */
  live?: string[];
}
/** A price needs the data first: `Desk` has to fetch what this entry stands for. */
type Fetch = { fetch: string };
const SALE = 'sale';
/** What the payment service said last, and which data fits on a page. Both only save time. */
const SERVICE = 'soon/service';
const SIZES = 'soon/sizes';
/** What the publisher still has to set. Without a lowest price everything could be had for nothing. */
const missing = (env: Env) =>
  !solanaAddress.safeParse(env.PAY_TO).success ? 'PAY_TO' : /^[1-9][0-9]{0,17}$/.test(String(env.LOWEST_PRICE)) ? '' : 'LOWEST_PRICE';

const log = (what: string, error: unknown) =>
  console.error(JSON.stringify({ at: 'paywall', what, why: (error as Error).message.slice(0, 200) }));

/** AXP's answer. More than any honest one can have isn't read: this object is needed for every sale. */
const answerOf = async (r: Response): Promise<unknown> => JSON.parse(new TextDecoder().decode(await readCapped(r, 2_000_000)));

/** Live data: how often a minute we look at the publisher's site at most. */
const LOOKS = 60;

/** The publisher's own Solana nodes: secrets, because their addresses may hold keys. The second should belong to somebody else than the first. */
const nodes = (env: Env) => {
  const { SOLANA_NODE, SOLANA_NODE_2 } = env as { SOLANA_NODE?: string; SOLANA_NODE_2?: string };
  return nodesOf(SOLANA_NODE, SOLANA_NODE_2);
};
/** A visit waits no longer than this for the price beside it. Without one it takes the longer way. */
const PRICE_WITHIN = 800;

/** One object for the whole site: what AXP last sent, and the secrets this Worker made for itself. */
export class Site extends DurableObject<Env> {
  #ready: Promise<{ shelf: Shelf; receiptKey: string; prices: Prices }> | undefined;
  readonly #service = facilitator(this.env.FACILITATOR_URL, {
    get: () => this.ctx.storage.kv.get<Remembered>(SERVICE),
    put: (r) => this.ctx.storage.kv.put(SERVICE, r),
  });
  readonly #nodes = nodes(this.env);
  #start() {
    this.#ready ??= this.#load().catch((error) => {
      this.#ready = undefined;
      throw error;
    });
    return this.#ready;
  }
  async #load() {
    if (missing(this.env)) throw new Error(`${missing(this.env)} is not set`);
    const store: Store = this.ctx.storage.kv;
    const receipts = await ownKey(store, 'receipts');
    if (!store.get('own/memo')) store.put('own/memo', crypto.getRandomValues(new Uint8Array(32)));
    const shelf = new Shelf(
      store,
      {
        siteId: this.env.SITE_ID,
        rootKey: this.env.AXP_ROOT_KEY,
        payTo: solanaAddress.parse(this.env.PAY_TO),
        lowestPrice: BigInt(this.env.LOWEST_PRICE),
        memoSecret: store.get('own/memo') as Uint8Array,
        receiptKey: receipts.signing,
      },
      Date.now,
    );
    const prices = new Prices({
      now: Date.now,
      uuid: () => crypto.randomUUID(),
      shelf,
      quote: async (o) => {
        // Before anything is counted: each question for live data uses up one of the looks of this minute, and anybody can ask here.
        if (this.ctx.storage.kv.get<ForSale>(SALE)?.live?.includes(o.resourceId)) return;
        const q = await this.quote(o);
        return typeof q === 'string' || 'fetch' in q ? undefined : q;
      },
      fits: (hash) => this.#fits(hash),
    });
    return { shelf, receiptKey: receipts.x, prices };
  }
  /** Data never changes under its fingerprint, so one look is enough. But it can be deleted: a look that was kept in the storage counts for five minutes. */
  readonly #sizes = new Map<string, boolean>(this.#seen().map(([hash]) => [hash, true]));
  /** What was there and fits, and when we looked. */
  #seen(): [hash: string, at: number][] {
    return (this.ctx.storage.kv.get<[string, number][]>(SIZES) ?? []).filter(([, at]) => Date.now() - at < 5 * 60_000);
  }
  /** `afresh`: looks also when it knows, and keeps the answer for an object that was forgotten in between. */
  async #fits(hash: string, afresh = false): Promise<boolean> {
    const known = this.#sizes.get(hash);
    if (known !== undefined && !afresh) return known;
    const keep = (yes: boolean) => {
      const others = this.#seen().filter(([h]) => h !== hash);
      this.ctx.storage.kv.put(SIZES, yes ? [...others, [hash, Date.now()]] : others);
    };
    const { value, metadata } = await this.env.DATA.getWithMetadata<{ type?: string }>(hash, 'stream');
    if (!value) {
      this.#sizes.delete(hash);
      if (afresh) keep(false);
      return false; // it may still come: the storage needs a moment
    }
    let size = 0;
    for await (const part of value) {
      size += part.length;
      if (size > LONG) break; // leaving the loop ends the reading
    }
    const fits = DATA_TYPES.includes(metadata?.type ?? '') && fitsOnPage(metadata?.type ?? '', size);
    if (this.#sizes.size >= 1_000) this.#sizes.clear();
    this.#sizes.set(hash, fits);
    if (afresh) keep(fits);
    return fits;
  }
  async keys(): Promise<KeyList> {
    return (await this.#start()).shelf.keys();
  }
  /**
   * `copy`: live data that this open has just fetched, and for which entry. It counts only if exactly that entry is still on sale: somebody may
   * have stopped or replaced it in the meantime.
   */
  async quote(
    o: { resourceId: string; offerId: string; openId: string },
    copy?: { entry: string; hash: string },
  ): Promise<Quoted | string | Fetch> {
    const { shelf } = await this.#start();
    // If more answers of the payment service get lost today, nobody could tell who paid. So nobody shall pay for nothing.
    if (!this.#nodes.length && shelf.usedUp()) return 'too_many_unclear';
    const sale = this.ctx.storage.kv.get<ForSale>(SALE); // only the data page knows live data
    if (!copy && sale?.live?.includes(o.resourceId)) return this.#mayFetch(o, sale.pages[o.resourceId]);
    const payer = await this.#service.feePayer();
    const { pages, live } = await this.#forSale(); // after the wait: somebody may have pressed "Stop selling" in it
    const mine = Object.hasOwn(pages, o.resourceId) ? pages[o.resourceId] : undefined;
    if (live.includes(o.resourceId) !== !!copy || (copy && copy.entry !== mine)) return 'no_data';
    return shelf.quote(o, payer, copy?.hash ?? mine);
  }
  /** How many looks there were in this minute. */
  readonly #looks = { minute: 0, count: 0 };
  /**
   * May an open look at the publisher's site for this page now? Every reason against a price is checked first, so nobody can make us call the site
   * for a page that isn't sold.
   */
  async #mayFetch(o: { resourceId: string; offerId: string; openId: string }, entry: string | undefined): Promise<string | Fetch> {
    const no = await (await this.#start()).shelf.quote(o, '', entry);
    if (typeof no === 'string') return no;
    const minute = Math.floor(Date.now() / 60_000);
    if (this.#looks.minute !== minute) Object.assign(this.#looks, { minute, count: 0 });
    if (++this.#looks.count > LOOKS || !entry) return 'no_data';
    void this.#service.feePayer().catch(() => {}); // asked while the site is asked: AXP waits only three seconds for both
    return { fetch: entry };
  }
  /** What is for sale. The data page's list, once it has taken over; until then the one that the publisher's command left in the storage. */
  async #forSale(): Promise<{ pages: Record<string, string>; live: string[] }> {
    const mine = () => {
      const list = this.ctx.storage.kv.get<ForSale>(SALE);
      return list && { pages: list.pages, live: list.live ?? [] };
    };
    const now = mine();
    if (now) return now;
    const { pages = {} } = JSON.parse((await this.env.DATA.get(PAGES)) || '{}') as Partial<ForSale>;
    return mine() ?? { pages, live: [] }; // it may have taken over while we read
  }
  /** Only for our data page (`Desk`). From the first call on, the list in the storage counts for nothing. */
  async sell(rev: number, pages: Record<string, string>, live: string[]): Promise<void> {
    if (rev > (this.ctx.storage.kv.get<ForSale>(SALE)?.rev ?? -1)) this.ctx.storage.kv.put<ForSale>(SALE, { rev, pages, live });
  }
  /** Tells AXP the fingerprints of what is for sale here, and says which list that was. */
  async tellAxp(): Promise<{ code: string; rev?: number; unknown?: string[] }> {
    const list = this.ctx.storage.kv.get<ForSale>(SALE);
    if (!list) return { code: 'try_again' };
    return { ...(await this.#tell(list.pages)), rev: list.rev };
  }
  /** The pages that this site has at AXP. */
  async pagesAtAxp(): Promise<PageAtAxp[] | 'refused'> {
    const { shelf } = await this.#start();
    const r = await this.#toAxp('/v1/pages', await shelf.pages());
    if (r.status === 200) return pagesAnswer.parse(await answerOf(r)).pages;
    await r.body?.cancel();
    if (r.status === 403) return 'refused';
    throw new Error(`AXP: ${r.status}`);
  }
  /** A knock and nothing more: AXP looks for itself. */
  async entered(): Promise<void> {
    const r = await this.#toAxp('/v1/installed', JSON.stringify({ siteId: this.env.SITE_ID }));
    await r.body?.cancel();
  }
  #toAxp = (path: string, body: string) =>
    fetch(`${this.env.AXP_URL}${path}`, { method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  async #tell(pages: Record<string, string>): Promise<{ code: string; unknown?: string[] }> {
    const { shelf } = await this.#start();
    // Told every time, also when it looks as if AXP knows already: what we last heard from AXP may be older than what it was last told.
    const r = await this.#toAxp('/v1/data', await shelf.data(pages));
    if (r.status === 200) return { code: 'told', unknown: ((await answerOf(r)) as { unknown: string[] }).unknown };
    await r.body?.cancel();
    return { code: r.status === 403 ? 'refused' : 'try_again' };
  }
  /**
   * AXP says that this payment landed. The publisher's own Solana nodes know, if there are any (SOLANA_NODE and SOLANA_NODE_2).
   * Without one AXP is believed a few times a day, and each time stands in the log.
   */
  async landed(tx: string): Promise<boolean> {
    // Asked again when the reader comes back, if none of them knows now.
    if (this.#nodes.length) return oneSaysLanded(this.#nodes, tx, (error) => log('your Solana node gave no answer', error));
    const { shelf } = await this.#start();
    const yes = shelf.believe(tx);
    log(yes ? 'believed AXP that this payment landed' : 'did not believe AXP any more today', new Error(tx));
    return yes;
  }
  async receipt(sale: Message<'sale'>): Promise<string> {
    return (await this.#start()).shelf.receipt(sale);
  }
  async visit(o: Parameters<Shelf['visit']>[0]): Promise<string> {
    const { shelf } = await this.#start();
    this.#service.ahead(); // AXP may ask for the price in a moment, and the reader is waiting
    return shelf.visit(o);
  }
  /** The visit as above, and beside it the price of one new open if this link may take the short route. */
  async opened(o: Parameters<Shelf['visit']>[0]): Promise<{ visit: string; beside?: Beside | undefined }> {
    const { prices } = await this.#start();
    const visit = await this.visit(o);
    const price = prices.beside(o, visit).catch((error) => void log('no price beside the visit', error));
    return { visit, beside: await Promise.race([price, scheduler.wait(PRICE_WITHIN).then(() => undefined)]) };
  }
  /**
   * ChatGPT has just read a page with an offer, and its person may say yes in a moment. What a price needs from others is asked for now, because this
   * object will be forgotten before that. It promises nothing: a price is worked out as before, and what is missing is asked for then.
   */
  async soon(resourceId: string): Promise<void> {
    await this.#start();
    this.#service.ahead();
    const { pages, live } = await this.#forSale();
    const hash = Object.hasOwn(pages, resourceId) && !live.includes(resourceId) && pages[resourceId];
    if (hash) await this.#fits(hash, true);
  }
  async noted(o: Parameters<Prices['noted']>[0]): Promise<Quoted | undefined> {
    return (await this.#start()).prices.noted(o);
  }
  async gave(o: Parameters<Shelf['gave']>[0]): Promise<string> {
    return (await this.#start()).shelf.gave(o);
  }
  /**
   * The publisher's command put new data in the storage. `expected` is the fingerprint of the list it wrote, with a random word in it, so only
   * they can make us tell AXP. Null when the data page keeps the list: an old one must not be told any more.
   */
  async data(expected: string): Promise<{ code: string; unknown?: string[]; elsewhere?: Record<string, string> } | null> {
    if (this.hasDataPage()) return null;
    try {
      const list = await this.env.DATA.get(PAGES);
      if (!list || (await sha256(list)) !== expected) return { code: 'not_yet' }; // storage needs up to a minute to show it everywhere
      const said = await this.#tell((JSON.parse(list) as ForSale).pages);
      if (said.code !== 'told') return said;
      // A page that AXP looks for at another path never shows an offer, and nothing else would say why.
      const { shelf } = await this.#start();
      const front = this.env.OWN_ADDRESS ? (JSON.parse((await this.env.DATA.get(FRONT)) || '{}') as Record<string, { id: string }>) : {};
      const elsewhere = Object.entries(front).flatMap(([path, { id }]) => {
        const at = shelf.pathOf(id);
        return at && at !== path ? [[id, at]] : [];
      });
      return { ...said, elsewhere: Object.fromEntries(elsewhere) };
    } catch (error) {
      log('data', error);
      return { code: 'try_again' };
    }
  }
  /** Does the data page write here, and nobody else? Also when somebody took the setting away again: its list still counts. */
  hasDataPage(): boolean {
    return !!this.env.DATA_PAGE_LOGIN || this.ctx.storage.kv.get(SALE) !== undefined;
  }
  async about(): Promise<{ receiptKey: string; dataPage: boolean }> {
    return { receiptKey: (await this.#start()).receiptKey, dataPage: this.hasDataPage() };
  }
  /** Keys first, because the others are checked with them. */
  async update(body: string): Promise<string> {
    let news: Record<string, unknown>;
    try {
      news = JSON.parse(body) as Record<string, unknown>;
    } catch {
      log('update refused', new Error('not readable')); // the fault's own words would carry a stranger's text into the log
      return 'refused';
    }
    try {
      const { shelf } = await this.#start();
      const known = await shelf.update(news, (list) => this.env.DATA.put(SHOWN, list));
      return known ? 'ok' : 'refused';
    } catch (error) {
      log('update refused', error);
      return 'refused';
    }
  }
}

/** Live data as it was when this open got its price. The reader gets exactly this, whatever the site says a second later. */
const COPY = 'live/';

/** One object per paid open. */
export class Paid extends DurableObject<Env> {
  readonly #open: PaidOpen;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const site = env.SITE.get(env.SITE.idFromName('one'));
    const service = facilitator(env.FACILITATOR_URL);
    this.#open = new PaidOpen(ctx.storage.kv, env.SITE_ID, {
      now: Date.now,
      alarm: (at) => void ctx.storage.setAlarm(at),
      keys: () => site.keys(),
      quote: async (o) => {
        const first = await site.quote(o);
        if (typeof first === 'string' || !('fetch' in first)) return first;
        const copy = await env.DESK.get(env.DESK.idFromName('one')).fresh(o.resourceId, first.fetch);
        if (!copy) return 'no_data'; // so nobody signs a payment
        const hash = await sha256(copy.body);
        const q = await site.quote(o, { entry: first.fetch, hash });
        if (typeof q !== 'string' && 'fetch' in q) return 'no_data';
        if (typeof q !== 'string') ctx.storage.kv.put<Data>(`${COPY}${hash}`, copy);
        return q;
      },
      receipt: (sale) => site.receipt(sale),
      gave: (o) => site.gave(o),
      noted: (o) => site.noted(o),
      landed: (tx) => site.landed(tx),
      confirmed: (tx) => bothSayLanded(nodes(env), tx),
      timed: (open, steps) => console.log(JSON.stringify({ at: 'paywall', open, steps })),
      verify: service.verify,
      settle: service.settle,
      kind: async (contentHash) => {
        const copy = ctx.storage.kv.get<Data>(`${COPY}${contentHash}`);
        if (copy) return copy.type;
        const { value, metadata } = await env.DATA.getWithMetadata<{ type?: string }>(contentHash, 'stream');
        await value?.cancel();
        return value && (metadata?.type ?? null);
      },
      load: async (contentHash) => {
        const copy = ctx.storage.kv.get<Data>(`${COPY}${contentHash}`);
        if (copy) return copy;
        const { value, metadata } = await env.DATA.getWithMetadata<{ type?: string }>(contentHash, 'arrayBuffer');
        return value && { body: new Uint8Array(value), type: metadata?.type ?? 'application/octet-stream' };
      },
    });
  }
  override async fetch(request: Request): Promise<Response> {
    const [, , , resourceId = '', offerId = '', openId = ''] = new URL(request.url).pathname.split('/');
    try {
      return await this.#open.handle(request.url, { resourceId, offerId, openId }, request.headers);
    } catch (error) {
      log('paid open', error);
      return Response.json({ state: 'try_again' }, { status: 503 });
    }
  }
  /**
   * AXP is signing a payment for this open, or says no. This object is started and the data brought close by; nothing is written down. The payment
   * service is not asked: each link has an object of its own, so nothing here could count how often a stranger makes us ask.
   */
  async soon(contentHash: string): Promise<void> {
    const { value } = await this.env.DATA.getWithMetadata(contentHash, 'stream');
    if (value) for await (const _ of value); // read once, so that the storage has it close by
  }
  /** The payment came with AXP's answer to a visit. Null: "being confirmed". */
  async take(url: string, o: Taking, payment: Payment, until: number): Promise<{ body: string; type: string } | null> {
    return this.#open.take(url, o, payment, until);
  }
  /** The page that `take` gave is on its way to the assistant. */
  async answered(): Promise<void> {
    this.#open.answered();
  }
  override async alarm(): Promise<void> {
    this.#open.wake();
    // The copy of live data goes when nobody can ask for it any more.
    const copies = [...this.ctx.storage.kv.list({ prefix: COPY })];
    const until = this.#open.needed();
    if (Date.now() >= until) for (const [key] of copies) this.ctx.storage.kv.delete(key);
    else if (copies.length && (await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(until);
  }
}

/**
 * What the publisher set here. Anybody can read it, the lowest price too: AXP asks for it before it knows any key of this site.
 */
const settings = (env: Env) => ({ siteId: env.SITE_ID, payTo: env.PAY_TO, lowestPrice: String(env.LOWEST_PRICE), version: VERSION });
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PAID = new RegExp(`^/\\.axp/paid/${UUID}/[a-z0-9]{6,16}/${UUID}$`);

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const { pathname, search } = url;
    if (isDataPage(url, env)) return dataPage(request, env, ctx);
    const place = placeOf(url, env.OWN_ADDRESS);
    if (place === 'shut') return Response.json({ code: 'unknown' }, { status: 404 });
    const about = { ...settings(env), backTo: BACK_TO, own: place === 'whole' };
    const site = env.SITE.get(env.SITE.idFromName('one'));
    if (request.method === 'GET' && search === '' && PAID.test(pathname))
      return env.PAID.get(env.PAID.idFromName(pathname.slice(-36))).fetch(request);
    if (request.method === 'GET' && pathname === '/.axp/key' && missing(env))
      return Response.json({ ...about, code: 'not_set', missing: missing(env), dataPage: !!env.DATA_PAGE_LOGIN }, { status: 503 });
    if (request.method === 'GET' && pathname === '/.axp/key') return Response.json({ ...about, ...(await site.about()) });
    const list = /^\/\.axp\/data\/sha256(?::|%3A)([0-9a-f]{64})$/i.exec(pathname)?.[1];
    if (request.method === 'POST' && list) {
      const said = await site.data(`sha256:${list}`);
      return Response.json(said ?? { code: 'unknown' }, { status: said ? 200 : 404 });
    }
    if (request.method === 'POST' && pathname === '/.axp/update') {
      if (!(Number(request.headers.get('content-length') ?? Number.NaN) <= 8_000_000))
        return Response.json({ code: 'too_large' }, { status: 413 });
      const said = await site.update(await request.text());
      return Response.json({ code: said, ...settings(env) }, { status: said === 'ok' ? 200 : 400 });
    }
    if (request.method === 'HEAD' && pathname.startsWith('/.axp/o/'))
      return new Response(null, { headers: { ...ANSWER_HEADERS, 'content-type': 'text/html; charset=utf-8' } }); // only a look: nobody is told and nothing is paid
    if (request.method === 'GET' && pathname.startsWith('/.axp/o/'))
      return answerLink(
        request,
        env,
        (o) => site.opened(o),
        (work) => ctx.waitUntil(work),
      );
    // Everything under /.axp/ is ours and stays shut. Everything else is the publisher's, and must work whatever happens to us.
    if (/^\/\.axp(\/|$)/i.test(pathname)) return Response.json({ code: 'unknown' }, { status: 404 });
    const soon = (resourceId: string) => ctx.waitUntil(site.soon(resourceId).catch((error) => log('not made ready', error)));
    if (place === 'whole') return ownAddress(request, env, soon);
    ctx.passThroughOnException(); // the last net: an error we did not think of still gives the publisher's own page
    return page(request, env, soon);
  },
} satisfies ExportedHandler<Env>;
