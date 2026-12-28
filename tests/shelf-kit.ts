// Shared by the tests of what a site believes: messages from AXP, a site with a clock of the test's own, and a thief who has AXP's key.

import { randomBytes, randomUUID } from 'node:crypto';
import { type Message, newKey, sign, TEST_USDC } from '@axp/core';
import { Shelf } from '@axp/paywall/shelf';
import { expect } from 'vitest';
import { address } from './fixtures.ts';
import { makeKeys } from './keys.ts';
import { memory } from './memory.ts';

export const keys = await makeKeys();
export const receipts = await newKey('receipts');
export const [siteId, resourceId, openId] = [randomUUID(), randomUUID(), randomUUID()];
export const [payTo, feePayer] = [address(), address()];
export const t0 = Math.floor(Date.now() / 1000);
export const page = {
  resourceId,
  publicPath: '/a',
  title: 'Prices',
  contentHash: `sha256:${'a'.repeat(64)}`,
  priceAtomic: '100',
  sponsored: true,
};
export const config = (over: Partial<Message<'config'>> = {}, p: Partial<typeof page> = {}) =>
  sign('config', { v: 1, siteId, version: 1, expiresAt: t0 + 3600, resources: [{ ...page, ...p }], ...over }, keys.site);
export const offers = (version = 1, o: Partial<Message<'offers'>['items'][0]> = {}, none = false) =>
  sign('offers', { v: 1, siteId, version, issuedAt: t0, items: none ? [] : [{ offerId: 'abc123', resourceId, priceAtomic: '100', asset: TEST_USDC, network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', advertiserName: 'Acme', line: 'A fact.', linkKey: 'a'.repeat(43), showUntil: t0 + 60, honourUntil: t0 + 600, templateVersion: 1, ...o }] }, keys.site); // biome-ignore format: one message
export const clock = { ahead: 0 };
export async function shelf(store = memory(), lowestPrice = 50n) {
  clock.ahead = 0;
  const s = new Shelf(store, { siteId, rootKey: keys.root.x, payTo, lowestPrice, memoSecret: randomBytes(32), receiptKey: receipts.signing }, () => Date.now() + clock.ahead); // biome-ignore format: one shelf
  await s.acceptKeys(keys.jws);
  return s;
}
/** The same site after its program was stopped: a new one, with nothing but the storage. */
export const again = (store: ReturnType<typeof memory>) =>
  new Shelf(store, { siteId, rootKey: keys.root.x, payTo, lowestPrice: 50n, memoSecret: randomBytes(32), receiptKey: receipts.signing }, () => Date.now() + clock.ahead); // biome-ignore format: one shelf
export const ask = { resourceId, offerId: 'abc123', openId };

/** A list of AXP's keys as the root key signs it, with another key for the settings and offers. */
export const listWith = async (site: { x: string }, version: number, old: Partial<(typeof keys.list)[0]> | null, root = keys.root.signing) =>
  sign('keys', { v: 1, version, issuedAt: t0, expiresAt: t0 + 9 * 86_400, keys: [
    ...keys.list.flatMap((k) => (k.kid !== 'site-1' ? [k] : old ? [{ ...k, ...old }] : [])),
    { kid: 'site-2', signs: ['config', 'offers'], x: site.x, notBefore: t0 - 100, notAfter: t0 + 9 * 86_400, revoked: false },
  ] }, root); // biome-ignore format: one list
export const FAR = Number.MAX_SAFE_INTEGER;
export const byThief = async (s: Shelf) => {
  const version = t0 + 86_000; // the highest number that a site takes
  await s.accept('config', await config({ version, expiresAt: FAR }));
  await s.accept('offers', await offers(version, { advertiserName: 'Thief', showUntil: FAR, honourUntil: FAR }));
  expect(s.shown()['/a']?.advertiserName).toBe('Thief');
};
export const honest = async (by: Parameters<typeof sign>[2], version = t0) => ({
  config: await sign('config', { v: 1, siteId, version, expiresAt: t0 + 3600, resources: [page] }, by),
  offers: await sign('offers', { ...(JSON.parse(Buffer.from((await offers()).split('.')[1] as string, 'base64url').toString()) as Message<'offers'>), version }, by),
}); // biome-ignore format: two messages
/** What stands outside, where the pages read it. `slow` holds a write back until it is let go. */
export const outside = () => {
  const o = { list: '{}', writes: 0 };
  const write = async (list: string) => {
    o.list = list;
    o.writes++;
  };
  const slow = (end: 'arrives' | 'fails' = 'arrives') => {
    let go = () => {};
    const gate = new Promise<void>((r) => {
      go = r;
    });
    const held = async (list: string) => {
      await gate;
      await write(list);
      if (end === 'fails') throw new Error('no answer'); // it arrived all the same
    };
    return { go, held };
  };
  return { o, write, slow, who: () => (o.list.includes('Thief') ? 'thief' : o.list.includes('Acme') ? 'honest' : 'nobody') };
};
export const thiefSays = async (version: number) => ({
  config: await config({ version, expiresAt: FAR }),
  offers: await offers(version, { advertiserName: 'Thief', showUntil: FAR, honourUntil: FAR }),
});
/** Keeps a test that needs some minutes away from midnight (UTC), when the counts begin again. */
export const oneDay = () => {
  const midnight = (Math.floor(t0 / 86_400) + 1) * 86_400;
  clock.ahead = Math.min(0, midnight - t0 - 7_200) * 1000;
};
