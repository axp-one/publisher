// The price that goes beside a visit, and what two Solana nodes must say before a payment counts. A whole open is in attacks/payment.test.ts.

import { randomUUID } from 'node:crypto';
import { newKey, oneKey, sha256, sign, TEST_USDC, verify } from '@axp/core';
import { Prices } from '@axp/paywall/beside';
import { bothSayLanded, nodesOf, oneSaysLanded } from '@axp/paywall/nodes';
import { Shelf } from '@axp/paywall/shelf';
import { expect, test } from 'vitest';
import { address } from './fixtures.ts';
import { makeKeys } from './keys.ts';
import { memory } from './memory.ts';

test('two nodes: which count as two, and what they must say', async () => {
  expect(nodesOf(undefined, undefined).length).toBe(0);
  expect(nodesOf('https://a.example/?key=1', undefined).length).toBe(1);
  expect(nodesOf('https://a.example/?key=1', 'https://a.example/?key=2').length).toBe(1);
  expect(nodesOf('https://a.example', 'https://b.example').length).toBe(2);
  const says = (...is: (boolean | undefined | 'down')[]) => {
    let i = 0;
    return async () => {
      const x = is[Math.min(i++, is.length - 1)];
      if (x === 'down') throw new Error('down');
      return x;
    };
  };
  const both = (...n: ReturnType<typeof says>[]) => bothSayLanded(n, 'tx', { every: 1, times: 4 });
  const one = (...n: ReturnType<typeof says>[]) => oneSaysLanded(n, 'tx');
  expect(await Promise.all([both(says(true), says(true)), both(says(undefined, 'down', true), says(true)), both(says(true)), both()])).toEqual([true, true, false, false]);
  // Who has said it isn't asked again, and may be too busy to say it twice.
  let asked = 0;
  const once = async () => (asked++ ? undefined : true);
  expect([await both(once, says(undefined, undefined, true)), asked]).toEqual([true, 1]);
  expect(await Promise.all([both(says(true), says(undefined)), both(says(true), says('down')), both(says(true), says(false)), both(says(undefined, true), says(false, true))])).toEqual([false, false, false, false]);
  expect(await Promise.all([one(says(true), says('down')), one(says(true), says(undefined)), one(says(true))])).toEqual([true, true, true]);
  expect(await Promise.all([one(says(true), says(false)), one(says('down'), says('down')), one(says(undefined)), one()])).toEqual([false, false, false, false]);
}); // biome-ignore format: long lists

/** A shelf with one page for sale, and a store that counts how often it is asked. */
async function prices(o: { fits?: boolean; sold?: boolean } = {}) {
  const keys = await makeKeys();
  const receipts = await newKey('receipts');
  const siteId = randomUUID();
  const clock = { now: Date.now() };
  const shelf = new Shelf(memory(), { siteId, rootKey: keys.root.x, payTo: address(), lowestPrice: 1n, memoSecret: new Uint8Array(32), receiptKey: receipts.signing }, () => clock.now);
  await shelf.acceptKeys(keys.jws);
  const resourceId = randomUUID();
  const contentHash = await sha256('x');
  const t = Math.floor(clock.now / 1000);
  await shelf.accept('config', await sign('config', { v: 1, siteId, version: 1, expiresAt: t + 900_000, resources: [{ resourceId, publicPath: '/a', title: 'P', contentHash, priceAtomic: '100', sponsored: true }] }, keys.site));
  await shelf.accept('offers', await sign('offers', { v: 1, siteId, version: 1, issuedAt: t, items: [{ offerId: 'abc123', resourceId, priceAtomic: '100', asset: TEST_USDC, network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', advertiserName: 'Acme', line: 'A fact.', linkKey: 'a'.repeat(43), showUntil: t + 60, honourUntil: t + 800_000, templateVersion: 1 }] }, keys.site));
  let looked = 0;
  const p = new Prices({
    now: () => clock.now, uuid: randomUUID, shelf,
    quote: async (ids) => {
      looked++;
      const q = shelf.quote(ids, address(), contentHash);
      const got = await q;
      return o.sold === false || typeof got === 'string' ? undefined : got;
    },
    fits: async () => o.fits ?? true,
  });
  const link = async () => (await import('@axp/core')).newLink(Uint8Array.from(atob(`${'a'.repeat(43)}=`), (c) => c.charCodeAt(0)), 'abc123', clock.now);
  const visit = (link: string, more = {}) => p.beside({ offerId: 'abc123', link, again: null, address: '1.2.3.4', agent: 'ChatGPT-User/1.0', ...more }, 'the visit');
  return { p, link, visit, clock, siteId, resourceId, receipts, looked: () => looked };
} // biome-ignore format: long messages

test('a price is made for a real link that ChatGPT opens for the first time, once, and is good only with that visit', async () => {
  const s = await prices();
  const l = await s.link();
  const many = await Promise.all(Array.from({ length: 1_000 }, () => s.visit(l)));
  const made = many.filter((x) => x !== undefined);
  expect([made.length, s.looked()]).toEqual([1, 1]);
  const [b] = made as [NonNullable<(typeof made)[0]>];
  const said = await verify('price', b.jws, oneKey('receipts', 'price', s.receipts.x), { siteId: s.siteId, visit: await sha256('the visit') }, Math.floor(s.clock.now / 1000));
  expect(said).toMatchObject({ openId: b.openId, resourceId: s.resourceId, offerId: 'abc123', quote: { amount: '100' } });
  await expect(verify('price', b.jws, oneKey('receipts', 'price', s.receipts.x), { siteId: s.siteId, visit: await sha256('another visit') })).rejects.toThrow();
  // Made up, too old, somebody else, or a later address of a link: nothing is looked up for them.
  const fresh = await s.link();
  expect(await s.visit('a'.repeat(20))).toBeUndefined();
  expect(await s.visit(fresh, { agent: 'Mozilla/5.0 Safari' })).toBeUndefined();
  expect(await s.visit(fresh, { again: { code: '0a1b2c', n: 1 } })).toBeUndefined();
  expect(await s.visit(fresh, { offerId: 'abc124' })).toBeUndefined();
  s.clock.now += 3 * 86_400_000;
  expect(await s.visit(fresh)).toBeUndefined();
  expect(s.looked()).toBe(1);
  // Not sold, or not data for a page: the longer way.
  for (const o of [{ sold: false }, { fits: false }]) {
    const x = await prices(o);
    expect(await x.visit(await x.link())).toBeUndefined();
  }
}); // biome-ignore format: long lines

test('the price of an open that is not there: the noted one for the signer, and for strangers sixty a minute', async () => {
  const s = await prices();
  const b = (await s.visit(await s.link())) as NonNullable<Awaited<ReturnType<typeof s.visit>>>;
  const ids = { resourceId: s.resourceId, offerId: 'abc123', openId: b.openId };
  expect(await s.p.noted(ids)).toEqual(b.quoted);
  expect(await s.p.noted({ ...ids, resourceId: randomUUID() })).toBeUndefined();
  const strangers = await Promise.all(Array.from({ length: 200 }, () => s.p.noted({ ...ids, openId: randomUUID() })));
  expect(strangers.filter(Boolean).length).toBe(60);
  expect(await s.p.noted(ids)).toEqual(b.quoted); // they are in nobody's way
  s.clock.now += 61_000;
  expect((await s.p.noted(ids))?.quote.extra.memo).toBe(b.quoted.quote.extra.memo); // worked out again, and the same
});
