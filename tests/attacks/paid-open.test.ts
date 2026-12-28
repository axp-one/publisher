// One paid open alone, with a clock of the test's own: attempts to get data without a payment for it, and a program that dies at any step.

import { randomBytes, randomUUID } from 'node:crypto';
import { DATA_MAX, type Message, NETWORK, newKey, paymentPayload, sha256, sign, TEST_USDC, toHeader } from '@axp/core';
import { type Outside, PaidOpen, type Settled } from '@axp/paywall/open';
import { type Address, base58, readPayment } from '@axp/solana';
import * as K from '@solana/kit';
import { expect, test, vi } from 'vitest';
import { address } from '../fixtures.ts';
import { makeKeys } from '../keys.ts';
import { memory } from '../memory.ts';
import { signedPayment, type Terms } from '../sponsor.ts';

const HOUR = 3_600_000;

const url = 'https://data.example.com/x';
const keys = await makeKeys();
const [service, sponsor] = await Promise.all([K.generateKeyPair(), K.generateKeyPair()]);
const [feePayer, payKey] = (await Promise.all([service, sponsor].map((k) => K.getAddressFromPublicKey(k.publicKey)))) as [Address, Address];
const body = new TextEncoder().encode('locked');
/** The number that a payment gets when the payment service signs it. */
const numberOf = async (wire: string) =>
  base58(await K.signBytes(service.privateKey, K.getTransactionDecoder().decode(K.getBase64Encoder().encode(wire)).messageBytes));

/** One open at a site, and AXP with all of its keys, honest or not. `over`: what goes wrong outside. */
async function opened(over: Partial<Outside> = {}, store = memory(), contentHash?: string) {
  const [siteId, openId, payTo] = [randomUUID(), randomUUID(), address()];
  const ids = { resourceId: randomUUID(), offerId: 'abc123', openId };
  const memo = randomUUID().replaceAll('-', '');
  const quote = { scheme: 'exact', network: NETWORK, amount: '100', asset: TEST_USDC, payTo, maxTimeoutSeconds: 60, extra: { feePayer, memo } } as const;
  const clock = { ms: Date.now() };
  /** Every payment that was handed to the payment service to be sent. */
  const sent: string[] = [];
  const hashOf = contentHash ?? (await sha256(body));
  const outside: Outside = {
    now: () => clock.ms,
    alarm: () => {},
    keys: async () => keys.list,
    quote: async () => ({ quote, contentHash: hashOf }),
    noted: async () => undefined,
    receipt: async () => 'receipt',
    gave: async () => 'gave',
    verify: async () => true,
    settle: async (payload) => {
      const { transaction } = (payload as { payload: { transaction: string } }).payload;
      sent.push(transaction);
      return { is: 'paid', tx: await numberOf(transaction) };
    },
    kind: async () => 'text/plain',
    load: async () => ({ body, type: 'text/plain' }),
    landed: async () => false,
    confirmed: async () => false,
    ...over,
  };
  const here = { open: new PaidOpen(store, siteId, outside) };
  const say = async (act: object, more: Record<string, string> = {}, by = keys.gateway) => {
    const at = Math.floor(clock.ms / 1000);
    const ask = await sign('ask', { v: 1, siteId, ...ids, iat: at, exp: at + 60, ...act } as Message<'ask'>, by);
    const r = await here.open.handle(url, ids, new Headers({ 'x-axp-ask': ask, ...more }));
    return [r.status, r.status === 200 ? await r.text() : ((await r.json()) as { state: string }).state];
  };
  const make = (over: Partial<Terms> = {}) =>
    signedPayment(
      { multisig: address() as Address, spendingLimit: address() as Address, payKey, payTo: payTo as Address, mint: TEST_USDC as Address, amount: 100n, memo, feePayer, blockhash: address(), units: 90_000, ...over },
      sponsor.privateKey,
    );
  const accessHash = await sha256('token');
  const pay = async (wire: string) =>
    say({ act: 'pay', paymentHash: (await readPayment(wire)).hash, accessHash }, { 'payment-signature': toHeader(paymentPayload(url, quote, wire)) });
  const fetchIt = (token = 'token', more: Record<string, string> = {}) => say({ act: 'fetch', accessHash }, { 'x-axp-access': token, ...more });
  const final = async (tx: string) =>
    sign('final', { v: 1, openId, memo, at: Math.floor(clock.ms / 1000), result: 'paid', tx, slot: '5' }, keys.jobs);
  return { ids, quote, siteId, outside, store, clock, sent, say, make, pay, fetchIt, final, here };
} // biome-ignore format: long lines

test('the data comes again for one hour after the payment, whichever way somebody asks, and never after it', async () => {
  const o = await opened();
  expect(await o.say({ act: 'quote' })).toEqual([402, 'quoted']);
  const wire = await o.make();
  expect(await o.pay(wire)).toEqual([200, 'locked']);
  o.clock.ms += HOUR - 1;
  for (const way of [() => o.pay(wire), o.fetchIt]) expect(await way()).toEqual([200, 'locked']);
  o.clock.ms += 1;
  for (const way of [() => o.pay(wire), o.fetchIt]) expect(await way()).toEqual([410, 'over']);
  expect(o.sent).toEqual([wire]);
});

test('a payment with a wrong wallet, amount, token, code or fee payer is never sent, and gives nothing', async () => {
  const wrong: Record<string, Partial<Terms>> = {
    wallet: { payTo: address() as Address },
    'too little': { amount: 99n },
    'too much': { amount: 101n },
    token: { mint: address() as Address },
    code: { memo: 'b'.repeat(32) },
    'who pays the fee': { feePayer: address() as Address },
  };
  for (const [what, terms] of Object.entries(wrong)) {
    const o = await opened();
    await o.say({ act: 'quote' });
    expect(await o.pay(await o.make(terms)), what).toEqual([410, 'closed']);
    expect([o.sent, await o.fetchIt()], what).toEqual([[], [404, 'unknown']]);
  }
});

test('one payment pays for one open: for a second one it counts for nothing, also when it was good for the first', async () => {
  const [first, second] = [await opened(), await opened()];
  for (const o of [first, second]) await o.say({ act: 'quote' });
  const wire = await first.make();
  expect(await first.pay(wire)).toEqual([200, 'locked']);
  expect(await second.pay(wire)).toEqual([410, 'closed']);
  expect(second.sent).toEqual([]);
});

test('twenty at the same moment: the payment is sent once, and a second payment for the same open is not taken', async () => {
  const o = await opened();
  await o.say({ act: 'quote' });
  const [wire, other] = [await o.make(), await o.make({ units: 90_001 })];
  const said = await Promise.all([...Array.from({ length: 20 }, () => o.pay(wire)), o.pay(other)]);
  expect(said.slice(0, 20).every(([status]) => status === 200)).toBe(true);
  expect(said[20]).toEqual([409, 'other_payment']);
  expect(o.sent).toEqual([wire]);
});

test('questions with another key, for another site or open, too old, or none at all begin nothing', async () => {
  const o = await opened();
  const forged = await newKey('gateway-1');
  expect(await o.say({ act: 'quote' }, {}, forged.signing)).toEqual([403, 'refused']);
  for (const act of [{ siteId: randomUUID() }, { openId: randomUUID() }, { iat: 1, exp: 61 }, { offerId: 'zzz999' }])
    expect(await o.say({ act: 'quote', ...act }), JSON.stringify(Object.keys(act))).toEqual([403, 'refused']);
  expect((await o.here.open.handle(url, o.ids, new Headers())).status).toBe(404);
  expect(o.store.data.size).toBe(0);
  // Whoever guesses the word of a paid open learns nothing either.
  await o.say({ act: 'quote' });
  await o.pay(await o.make());
  expect(await o.fetchIt('guess')).toEqual([404, 'unknown']);
});

test("a payment service that is silent, unclear, or names somebody else's payment as sent: no data, and nothing is sent twice", async () => {
  const foreign = base58(new Uint8Array(randomBytes(64)));
  const says: Record<string, () => Promise<Settled>> = {
    silent: () => Promise.reject(new Error('no answer')),
    unclear: async () => ({ is: 'unclear' }),
    'sent, without a number': async () => ({ is: 'pending' }),
    'sent, with the number of another payment that did land': async () => ({ is: 'pending', tx: foreign }),
  };
  for (const [what, settle] of Object.entries(says)) {
    let asked = 0;
    const o = await opened({ settle: () => settle().finally(() => asked++), confirmed: async (tx) => tx === foreign, landed: async (tx) => tx === foreign }); // biome-ignore format: one line
    await o.say({ act: 'quote' });
    const wire = await o.make();
    expect(await o.pay(wire), what).toEqual([202, 'pending']);
    expect(await o.fetchIt('token', { 'x-axp-final': await o.final(foreign) }), what).toEqual([202, 'pending']);
    for (let i = 0; i < 3; i++) expect(await o.pay(wire), what).toEqual([202, 'pending']);
    expect(asked, what).toBe(what.startsWith('sent') ? 2 : 1); // "sent" allows the same payment once more, and Solana takes the same one only once
  }
  const refuses = await opened({ verify: async () => false });
  await refuses.say({ act: 'quote' });
  expect([await refuses.pay(await refuses.make()), refuses.sent]).toEqual([[410, 'closed'], []]);
});

test('no payment is taken without AXP asking for it, later than a minute after the price, or for data that is not there', async () => {
  const o = await opened();
  await o.say({ act: 'quote' });
  const wire = await o.make();
  const header = { 'payment-signature': toHeader(paymentPayload(url, o.quote, wire)) };
  expect((await o.here.open.handle(url, o.ids, new Headers(header))).status).toBe(403); // with nobody's word
  expect(await o.say({ act: 'quote' }, header)).toEqual([403, 'refused']); // with a question for the price only
  const { hash } = await readPayment(await o.make({ units: 90_001 }));
  expect(await o.say({ act: 'pay', paymentHash: hash, accessHash: await sha256('token') }, header)).toEqual([403, 'refused']); // with its word for another one
  o.clock.ms += 60_000;
  expect(await o.pay(wire)).toEqual([410, 'closed']);
  expect(o.sent).toEqual([]);

  // The clock alone ends an open too, and it was set when the price was given.
  const rings: number[] = [];
  const left = await opened({ alarm: (at) => void rings.push(at) });
  await left.say({ act: 'quote' });
  expect(rings).toEqual([left.clock.ms + 60_000]);
  left.clock.ms += 30_000;
  left.here.open.wake(); // too early: it sets itself again
  expect(rings.length).toBe(2);
  left.clock.ms += 30_000;
  left.here.open.wake();
  expect(await left.say({ act: 'quote' })).toEqual([410, 'closed']);

  // No price for what isn't there, or for a program. And no payment if the data went away, was changed or is too large.
  for (const kind of [null, 'application/x-msdownload'])
    expect(await (await opened({ kind: async () => kind })).say({ act: 'quote' }), String(kind)).toEqual([410, 'no_data']);
  for (const found of [null, new TextEncoder().encode('other')]) {
    const gone = await opened({ load: async () => found && { body: found, type: 'text/plain' } });
    await gone.say({ act: 'quote' });
    expect([await gone.pay(await gone.make()), gone.sent]).toEqual([[503, 'try_again'], []]);
  }
  const large = new Uint8Array(DATA_MAX + 1);
  const big = await opened({ load: async () => ({ body: large, type: 'text/plain' }) }, memory(), await sha256(large));
  await big.say({ act: 'quote' });
  expect([await big.pay(await big.make()), big.sent]).toEqual([[503, 'try_again'], []]);
});

test('the clock rings while a payment is on its way: nothing is given up, and it rings again', async () => {
  const rings: number[] = [];
  let answer = (_: Settled) => {};
  const o = await opened({ alarm: (at) => void rings.push(at), settle: () => new Promise<Settled>((done) => (answer = done)) });
  await o.say({ act: 'quote' });
  const wire = await o.make();
  const paying = o.pay(wire);
  await vi.waitFor(() => expect(o.store.get<{ state: string }>('open')?.state).toBe('settling'));
  o.clock.ms += 60_000;
  o.here.open.wake();
  expect(rings.at(-1)).toBe(o.clock.ms + 60_000);
  answer({ is: 'paid', tx: await numberOf(wire) });
  expect(await paying).toEqual([200, 'locked']);
});

test('AXP says "paid" though nothing came here, or "it cannot land" after a payment: the one gives nothing, the other takes nothing away', async () => {
  const none = await opened({ landed: async () => true });
  await none.say({ act: 'quote' });
  const wire = await none.make();
  expect(await none.say({ act: 'quote' }, { 'x-axp-final': await none.final(await numberOf(wire)) })).toEqual([403, 'refused']);
  expect(await none.fetchIt()).toEqual([404, 'unknown']);

  const o = await opened();
  await o.say({ act: 'quote' });
  const paid = await o.make();
  await o.pay(paid);
  const no = await sign('final', { v: 1, openId: o.ids.openId, memo: o.quote.extra.memo, at: Math.floor(o.clock.ms / 1000), result: 'cannot_land' } as Message<'final'>, keys.jobs); // biome-ignore format: one message
  expect(await o.fetchIt('token', { 'x-axp-final': no })).toEqual([200, 'locked']);
});

test('whoever paid gets the data, also when AXP has no list of keys any more or the kind of data is not sold any more', async () => {
  let list = async () => keys.list;
  let type = 'text/plain';
  const o = await opened({ keys: () => list(), kind: async () => type, load: async () => ({ body, type }) });
  await o.say({ act: 'quote' });
  type = 'application/x-old';
  expect(await o.pay(await o.make())).toEqual([200, 'locked']);
  list = () => Promise.reject(new Error('no list of keys'));
  expect(await o.fetchIt()).toEqual([200, 'locked']);
});

test('killed before or after every single step: no data without a payment, one payment at most, and whoever paid gets the data', async () => {
  let died = 1;
  let steps = 0;
  for (let at = 0; died; at++) {
    died = 0;
    for (const when of ['before', 'after'] as const) {
      let [n, dead] = [0, false];
      const dies = new Error('killed');
      /** From the step where it dies on, nothing of this program does anything any more. */
      const step = <T>(work: () => T): T => {
        if (dead) throw dies;
        const here = n++ === at;
        if (here && when === 'before') dead = true;
        if (dead) throw dies;
        const r = work();
        if (!here) return r;
        dead = true;
        if (!(r instanceof Promise)) throw dies;
        return r.then(() => {
          throw dies;
        }) as T;
      };
      const o = await opened();
      await o.say({ act: 'quote' });
      const wire = await o.make();
      const { store, outside } = o;
      const mortal = {
        ...outside,
        ...Object.fromEntries((['keys', 'verify', 'settle', 'load', 'receipt'] as const).map((k) => [k, (...a: unknown[]) => step(() => (outside[k] as (...a: unknown[]) => unknown)(...a))])),
      } as Outside;
      const kept = { ...store, put: (k: string, x: unknown) => step(() => store.put(k, x)) };
      o.here.open = new PaidOpen(kept, o.siteId, mortal);
      const first = await o.pay(wire).catch(() => 'killed');
      if (dead) died++;
      else if (when === 'before') steps = at; // it never came so far: all steps are done
      const place = `${when} step ${at}`;
      if (first !== 'killed') expect(Array.isArray(first) && first[0] === 200 ? o.sent.length : 1, place).toBe(1);
      // It comes back with nothing but its storage. The clock rings, and AXP brings the same payment again.
      o.here.open = new PaidOpen(store, o.siteId, { ...outside, landed: async () => o.sent.length > 0 });
      o.clock.ms += 30_000;
      o.here.open.wake();
      let said = await o.pay(wire);
      if (said[0] !== 200) said = await o.fetchIt('token', { 'x-axp-final': await o.final(await numberOf(wire)) });
      // Killed between "I'm about to send it" and sending it: nobody paid, so nobody gets anything.
      expect(said, place).toEqual(o.sent.length ? [200, 'locked'] : [202, 'pending']);
      expect(o.sent.length, place).toBeLessThanOrEqual(1);
    }
  }
  expect(steps).toBeGreaterThan(6);
}); // biome-ignore format: long lines
