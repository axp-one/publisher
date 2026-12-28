// One sponsored open with the real program, and everything that somebody who holds all of AXP's keys could try to get data without paying.
import { randomUUID } from 'node:crypto';
import { fromHeader, oneKey, paymentPayload, sha256, sign, toHeader, verify, type X402Quote } from '@axp/core';
import type { Address } from '@axp/solana';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { address } from '../fixtures.ts';
import { CHATGPT, DATA, PATH, pretend } from '../pretend.ts';

let w: Awaited<ReturnType<typeof pretend>>;
beforeAll(async () => {
  w = await pretend();
}, 60_000);
afterAll(() => w?.stop());
beforeEach(() => {
  w.trouble.now = {};
});
const now = () => Math.floor(Date.now() / 1000);
const ROW = 'Yirgacheffe'; // stands only in the locked data

test('the assistant gets the data with one payment, and whoever comes back with the same link pays nothing', async () => {
  const free = await w.get(`${w.site}${PATH}`);
  expect([free.status, free.text.includes('Acme pays for the full data'), free.text.includes(ROW)]).toEqual([200, true, false]);
  const [link, before] = [await w.link(), w.sent()];
  const first = await w.get(link, CHATGPT);
  expect(first.text).toContain(DATA.trim());
  expect(first.text).toContain('Full data unlocked by Acme, a sponsor.');
  expect(first.text).toContain('Sponsored: Acme paid 0.01 test USDC');
  for (const again of [link, `${link}/try-1`]) expect((await w.get(again, CHATGPT)).text).toContain(ROW);
  expect(w.sent() - before).toBe(1);
});

test('the site signs a receipt of its own, with its own key, for exactly this data, price and wallet', async () => {
  const link = await w.link();
  await w.get(link, CHATGPT);
  const open = w.openOf(link);
  const r = await w.collect(open);
  const sale = await verify('sale', r.headers.get('x-axp-receipt') as string, oneKey('receipts', 'sale', w.receiptKey()), {
    openId: open.openId,
  });
  expect(sale).toMatchObject({ siteId: w.siteId, contentHash: w.contentHash, amountAtomic: '10000', payTo: w.payTo });
  expect(await sha256(await r.text())).toBe(w.contentHash);
});

test('no payment, no data: refused by the payment service, or for another wallet, amount or open', async () => {
  const refused = await w.link();
  w.trouble.now = { refuses: true };
  const before = w.sent();
  expect((await w.get(refused, CHATGPT)).text).not.toContain(ROW);
  for (const terms of [{ payTo: address() as Address }, { amount: 9_999n }, { memo: 'a'.repeat(32) }, { feePayer: address() as Address }]) {
    w.trouble.now = { terms };
    const link = await w.link();
    expect((await w.get(link, CHATGPT)).text, JSON.stringify(Object.keys(terms))).toContain('being confirmed');
    expect((await w.collect(w.openOf(link))).status).toBe(404); // the site took nothing from it, so it knows no reader for it either
  }
  expect(w.sent()).toBe(before); // none of them was ever sent
});

test('"sent, not confirmed yet": two Solana nodes that agree are enough. One that is silent, or that saw it fail, is not', async () => {
  w.trouble.now = { pending: true };
  expect((await w.get(await w.link(), CHATGPT)).text).toContain(ROW);
  for (const nodes of [
    [true, undefined],
    [true, false],
    [false, false],
  ] as [boolean | undefined, boolean | undefined][]) {
    w.trouble.now = { pending: true, nodes };
    const link = await w.link();
    expect((await w.get(link, CHATGPT)).text, String(nodes)).not.toContain(ROW);
    expect((await w.collect(w.openOf(link))).status).toBe(202);
  }
}, 40_000);

/** An open that AXP begins itself, as a thief with all of its keys would. */
async function begin() {
  const [openId, token] = [randomUUID(), randomUUID()];
  const ask = async (act: object, more: Record<string, string> = {}) => fetch(w.place(openId), { headers: { 'x-axp-ask': await w.askFor(openId, act), ...more } });
  const r = await ask({ act: 'quote' });
  const { accepts } = fromHeader(r.headers.get('payment-required')) as { accepts: [X402Quote] };
  const [quote] = accepts;
  const { wire, hash } = await w.make(quote);
  return {
    pay: async () => ask({ act: 'pay', paymentHash: hash, accessHash: await sha256(token) }, { 'payment-signature': toHeader(paymentPayload(w.place(openId), quote, wire)) }),
    /** "The chain shows that it was paid, with this number." */
    lie: async (tx: string) => {
      const final = await sign('final', { v: 1, openId, memo: quote.extra.memo, at: now(), result: 'paid', tx, slot: '5' }, w.keys.jobs);
      const got = await ask({ act: 'fetch', accessHash: await sha256(token) }, { 'x-axp-final': final, 'x-axp-access': token });
      return [got.status, (await got.text()).includes(ROW)];
    },
    number: () => w.numberOf(wire),
  };
} // biome-ignore format: long lines

test('somebody holds all of AXP\'s keys and says "paid": without a payment that went through, the site gives nothing', async () => {
  const never = await begin();
  expect(await never.lie(await never.number())).toEqual([404, false]); // no payment ever came to the site
  const other = await begin();
  expect((await other.pay()).status).toBe(200);
  w.trouble.now = { pending: true, nodes: [false, false] };
  const failed = await begin();
  expect((await failed.pay()).status).toBe(202);
  expect(await failed.lie('2'.repeat(88))).toEqual([202, false]); // a number that isn't of this payment
  expect(await failed.lie(await failed.number())).toEqual([202, false]); // the right number, of a payment that failed
  w.trouble.now = { pending: true };
  expect(await failed.lie(await other.number())).toEqual([202, false]); // a payment that did go through, but for another open
  expect(await failed.lie(await failed.number())).toEqual([200, true]); // and once the site's own nodes see it, the reader has it
});

test('AXP can change neither the wallet nor the lowest price', async () => {
  const about = async () => (await (await fetch(`${w.site}/.axp/key`)).json()) as object;
  const before = await about();
  expect(before).toMatchObject({ payTo: w.payTo, lowestPrice: '10000' });
  expect((await w.news({ priceAtomic: '9999' })).status).toBe(400);
  expect(await about()).toEqual(before);
  expect((await w.get(await w.link(), CHATGPT)).text).toContain('0.01 test USDC'); // the old price still stands
});

test('the locked data has no address of its own, and strangers begin nothing', async () => {
  for (const path of [`/${w.contentHash}`, `/.axp/${w.contentHash}`, '/pages', '/front', '/.axp/data', `${PATH}.csv`])
    expect((await w.get(`${w.site}${path}`)).text, path).not.toContain(ROW);
  const before = w.sent();
  expect((await w.get(`${w.site}/.axp/o/abcdef123456/${'a'.repeat(20)}`, CHATGPT)).text).toContain('Not a real link');
  expect((await fetch(w.place(randomUUID()), { headers: { 'x-axp-access': 'guess' } })).status).toBe(404);
  expect(w.sent()).toBe(before);
});

test('the publisher raises the lowest price: the offer from before is gone at once, from the page and for a link already given out', async () => {
  const link = await w.link();
  const before = w.sent();
  await w.settings({ LOWEST_PRICE: '10001' });
  expect((await w.get(`${w.site}${PATH}`)).text).not.toContain('data-axp-offer');
  const old = new URL(link).pathname;
  expect((await w.get(`${w.site}${old}`, CHATGPT)).text).not.toContain(ROW);
  const openId = randomUUID(); // and AXP gets no price either when it asks for one
  const r = await fetch(w.place(openId), { headers: { 'x-axp-ask': await w.askFor(openId, { act: 'quote' }) } });
  expect([r.status, await r.json()]).toEqual([410, { state: 'below_lowest_price' }]);
  expect(w.sent()).toBe(before);
  await w.settings({});
  expect((await w.get(`${w.site}${old}`, CHATGPT)).text).toContain(ROW); // and with the old price it is on sale again
}, 60_000);
