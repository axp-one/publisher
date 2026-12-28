// What a publisher's paywall believes: only AXP's signature, only newer versions, and never a wallet or a price the publisher did not set.

import { randomBytes, randomUUID } from 'node:crypto';
import { newKey, oneKey, sign, TEST_USDC, verify } from '@axp/core';
import { expect, test } from 'vitest';
import { memory, why } from './memory.ts';
import { ask, clock, config, feePayer, keys, offers, page, payTo, receipts, resourceId, shelf, siteId, t0 } from './shelf-kit.ts';

test('a quote comes from the site itself: its wallet, its list, and one memo per open', async () => {
  const s = await shelf();
  await s.accept('config', await config());
  await s.accept('offers', await offers());
  const q = await s.quote(ask, feePayer, page.contentHash);
  if (typeof q === 'string') throw new Error(q);
  expect(q.contentHash).toBe(page.contentHash);
  expect(q.quote).toMatchObject({ amount: '100', payTo, extra: { feePayer } });
  const again = await s.quote(ask, feePayer, page.contentHash);
  const other = await s.quote({ ...ask, openId: randomUUID() }, feePayer, page.contentHash);
  expect(again).toEqual(q);
  expect((other as typeof q).quote.extra.memo).not.toBe(q.quote.extra.memo);
});

test('refuses settings that are not from AXP, for another site, older, or below the lowest price', async () => {
  const s = await shelf();
  await s.accept('config', await config({ version: 5 }));
  expect(await why(s.accept('config', await config({ version: 5 })))).toBe('older than one already seen');
  expect(await why(s.accept('config', await config({ version: 6, siteId: randomUUID() })))).toBe('meant for someone else');
  expect(await why(s.accept('config', await config({ version: 6 }, { priceAtomic: '49' })))).toBe(
    'a price is below what this site accepts',
  );
  expect(await why(s.accept('offers', await offers(1, { priceAtomic: '49' })))).toBe('a price is below what this site accepts');
  expect(await why(s.accept('offers', await config({ version: 9 })))).toBe('wrong kind of message');
  const thief = await newKey('site-1');
  const forged = await sign('config', { v: 1, siteId, version: 7, expiresAt: t0 + 3600, resources: [page] }, thief.signing);
  expect(await why(s.accept('config', forged))).toBe('bad signature');
  const byGateway = await sign('config', { v: 1, siteId, version: 7, expiresAt: t0 + 3600, resources: [page] }, keys.gateway);
  expect(await why(s.accept('config', byGateway))).toBe('this key may not sign config');
  await s.accept('config', await config({ version: 6 })); // and the good ones still work after all that
});

test('a raised lowest price counts at once, also for offers that were taken in before it', async () => {
  const store = memory();
  const before = await shelf(store);
  await before.accept('config', await config());
  await before.accept('offers', await offers());
  const same = await shelf(store, 100n);
  expect([Object.keys(same.shown()), typeof (await same.quote(ask, feePayer, page.contentHash))]).toEqual([['/a'], 'object']);
  const raised = await shelf(store, 101n); // the publisher put a higher price into the settings, and AXP has not been here since
  expect([raised.shown(), await raised.quote(ask, feePayer, page.contentHash)]).toEqual([{}, 'below_lowest_price']);
});

test('three days after the last word from AXP nothing is sold, whatever end AXP wrote', async () => {
  const s = await shelf();
  const far = Number.MAX_SAFE_INTEGER;
  await s.accept('config', await config({ expiresAt: far }));
  await s.accept('offers', await offers(1, { showUntil: far, honourUntil: far }));
  expect(s.shown()['/a']?.until).toBeLessThanOrEqual(t0 + 3 * 86_400 + 60);
  clock.ahead = (3 * 86_400 - 60) * 1000;
  expect(await s.quote(ask, feePayer, page.contentHash)).toMatchObject({ contentHash: page.contentHash });
  clock.ahead = (3 * 86_400 + 60) * 1000;
  expect(await s.quote(ask, feePayer, page.contentHash)).toBe('settings_expired');
});

test('what stands on the pages: never on a page that is no longer sold, nor an offer that is only kept', async () => {
  const s = await shelf();
  await s.accept('config', await config());
  await s.accept('offers', await offers());
  expect(Object.keys(s.shown())).toEqual(['/a']);
  await s.accept('offers', await offers(2, { showUntil: 0 }));
  expect(s.shown()).toEqual({});
  await s.accept('offers', await offers(3));
  await s.accept('config', await config({ version: 2 }, { sponsored: false }));
  expect(s.shown()).toEqual({});
  await s.accept('config', await config({ version: 3, resources: [] }));
  expect(s.shown()).toEqual({});
});
test('4,000 promises with the longest words in a long alphabet still fit in one message', async () => {
  const s = await shelf();
  const one = { resourceId, priceAtomic: '100', asset: TEST_USDC, network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', advertiserName: 'क'.repeat(60), line: 'ख'.repeat(160), linkKey: 'a'.repeat(43), showUntil: 0, honourUntil: t0 + 600, templateVersion: 1 } as const;
  const items = Array.from({ length: 4000 }, (_, i) => ({ ...one, ...(i < 500 && { landingUrl: `https://a.example/${'x'.repeat(170)}?from=winter` }), offerId: randomBytes(6).toString('hex'), resourceId: randomUUID() }));
  const jws = await sign('offers', { v: 1, siteId, version: 1, issuedAt: t0, items }, keys.site);
  await s.accept('offers', jws);
  expect(jws.length).toBeLessThan(6_000_000); // with 500 pages of settings, 1.5 million, still below the 8 million a site reads
}); // biome-ignore format: long lines

test('tells AXP which data stands where, with the wallet and lowest price set here', async () => {
  const s = await shelf();
  const said = await verify('data', await s.data({ [resourceId]: page.contentHash }), oneKey('receipts', 'data', receipts.x), { siteId });
  expect(said).toMatchObject({ siteId, pages: { [resourceId]: page.contentHash }, payTo, lowestPriceAtomic: '50' });
});

test('gives no price for what is no longer offered', async () => {
  const s = await shelf();
  expect(await s.quote(ask, feePayer, page.contentHash)).toBe('settings_expired');
  await s.accept('config', await config());
  expect(await s.quote(ask, feePayer, page.contentHash)).toBe('unknown_offer');
  await s.accept('offers', await offers());
  expect(await s.quote(ask, feePayer, undefined)).toBe('no_data'); // the publisher put nothing on this page, whatever AXP says
  const mine = `sha256:${'b'.repeat(64)}`;
  expect(await s.quote(ask, feePayer, mine)).toMatchObject({ contentHash: mine }); // AXP named another one
  expect(await s.quote({ ...ask, offerId: 'zzz999' }, feePayer, page.contentHash)).toBe('unknown_offer');
  clock.ahead = 601_000;
  expect(await s.quote(ask, feePayer, page.contentHash)).toBe('offer_ended');
  clock.ahead = 3_601_000;
  expect(await s.quote(ask, feePayer, page.contentHash)).toBe('settings_expired');
  clock.ahead = 0;
  await s.accept('offers', await offers(2, {}, true)); // withdrawn: the row is still there, but its version is not
  expect(await s.quote(ask, feePayer, page.contentHash)).toBe('unknown_offer');
  await s.accept('offers', await offers(3));
  await s.accept('config', await config({ version: 2 }, { sponsored: false }));
  expect(await s.quote(ask, feePayer, page.contentHash)).toBe('unknown_offer');
});

test('the storage refuses the list for the pages: the same news once more makes up for it, and only then', async () => {
  const s = await shelf();
  const written: string[] = [];
  let full = false;
  const write = async (list: string) => {
    if (full) throw new Error('storage is busy');
    written.push(list);
  };
  const news = async (n: number, line = 'A fact.') => ({ config: await config({ version: n }), offers: await offers(n, { line }) });
  expect(await s.update(await news(1), write)).toBe(true);
  expect(await why(s.update(await news(1), write))).toBe('older than one already seen'); // the ordinary case: nothing to do, and nothing is written
  full = true;
  const two = await news(2, 'Another fact.');
  expect(await why(s.update(two, write))).toBe('storage is busy');
  full = false;
  expect(await why(s.update(two, write))).toBe('older than one already seen'); // not more often than every ten seconds: anyone can call us
  expect(written).toHaveLength(1);
  clock.ahead = 11_000;
  const forged = await sign(
    'config',
    { v: 1, siteId, version: 9, expiresAt: t0 + 3600, resources: [page] },
    (await newKey('site-1')).signing,
  );
  expect(await s.update(two, write).catch((e: Error) => e.message)).toBe(true);
  expect(written.at(-1)).toContain('Another fact.');
  expect(await why(s.update(two, write))).toBe('older than one already seen');
  expect(await why(s.update({ config: forged }, write))).toBe('bad signature');
  expect(written).toHaveLength(2);
  // While something is due, a forged message is still a forged message.
  full = true;
  expect(await why(s.update(await news(3), write))).toBe('storage is busy');
  full = false;
  clock.ahead = 22_000;
  expect(await why(s.update({ config: forged }, write))).toBe('bad signature');
});
