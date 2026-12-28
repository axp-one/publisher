// What a publisher's paywall believes: only AXP's signature, only newer versions, and never a wallet or a price the publisher did not set.

import { randomBytes, randomUUID } from 'node:crypto';
import { type Message, newKey, oneKey, sign, TEST_USDC, verify } from '@axp/core';
import { BELIEVED, SHOWS_A_DAY, Shelf } from '@axp/paywall/shelf';
import { expect, test, vi } from 'vitest';
import { address } from './fixtures.ts';
import { makeKeys } from './keys.ts';
import { memory, why } from './memory.ts';

const keys = await makeKeys();
const receipts = await newKey('receipts');
const [siteId, resourceId, openId] = [randomUUID(), randomUUID(), randomUUID()];
const [payTo, feePayer] = [address(), address()];
const t0 = Math.floor(Date.now() / 1000);
const page = {
  resourceId,
  publicPath: '/a',
  title: 'Prices',
  contentHash: `sha256:${'a'.repeat(64)}`,
  priceAtomic: '100',
  sponsored: true,
};
const config = (over: Partial<Message<'config'>> = {}, p: Partial<typeof page> = {}) =>
  sign('config', { v: 1, siteId, version: 1, expiresAt: t0 + 3600, resources: [{ ...page, ...p }], ...over }, keys.site);
const offers = (version = 1, o: Partial<Message<'offers'>['items'][0]> = {}, none = false) =>
  sign('offers', { v: 1, siteId, version, issuedAt: t0, items: none ? [] : [{ offerId: 'abc123', resourceId, priceAtomic: '100', asset: TEST_USDC, network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', advertiserName: 'Acme', line: 'A fact.', linkKey: 'a'.repeat(43), showUntil: t0 + 60, honourUntil: t0 + 600, templateVersion: 1, ...o }] }, keys.site); // biome-ignore format: one message
const clock = { ahead: 0 };
async function shelf(store = memory(), lowestPrice = 50n) {
  clock.ahead = 0;
  const s = new Shelf(store, { siteId, rootKey: keys.root.x, payTo, lowestPrice, memoSecret: randomBytes(32), receiptKey: receipts.signing }, () => Date.now() + clock.ahead); // biome-ignore format: one shelf
  await s.acceptKeys(keys.jws);
  return s;
}
const ask = { resourceId, offerId: 'abc123', openId };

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

test('without a node of its own a site believes AXP only a few times a day', async () => {
  const s = await shelf();
  const times = () => Array.from({ length: BELIEVED + 3 }, () => s.believe(address())).filter(Boolean).length;
  expect([s.believe('one'), s.believe('one'), s.usedUp()]).toEqual([true, true, false]); // the same payment counts once
  expect([times(), times(), s.usedUp(), s.believe('one')]).toEqual([BELIEVED - 1, 0, true, true]);
  clock.ahead = (86_401 - (t0 % 86_400)) * 1000; // right after midnight UTC
  expect([s.usedUp(), times()]).toEqual([false, BELIEVED]);
  clock.ahead = 0;
});
test('a stolen key cannot shut out every later update with a number from the future', async () => {
  const s = await shelf();
  expect(await why(s.accept('config', await config({ version: Number.MAX_SAFE_INTEGER })))).toBe('a version from the future');
  expect(await why(s.accept('offers', await offers(t0 + 2 * 86_400)))).toBe('a version from the future');
  await s.accept('config', await config({ version: t0 + 60 })); // a clock may be a little ahead
});

/** A list of AXP's keys as the root key signs it, with another key for the settings and offers. */
const listWith = async (site: { x: string }, version: number, old: Partial<(typeof keys.list)[0]> | null, root = keys.root.signing) =>
  sign('keys', { v: 1, version, issuedAt: t0, expiresAt: t0 + 9 * 86_400, keys: [
    ...keys.list.flatMap((k) => (k.kid !== 'site-1' ? [k] : old ? [{ ...k, ...old }] : [])),
    { kid: 'site-2', signs: ['config', 'offers'], x: site.x, notBefore: t0 - 100, notAfter: t0 + 9 * 86_400, revoked: false },
  ] }, root); // biome-ignore format: one list
const FAR = Number.MAX_SAFE_INTEGER;
const byThief = async (s: Shelf) => {
  const version = t0 + 86_000; // the highest number that a site takes
  await s.accept('config', await config({ version, expiresAt: FAR }));
  await s.accept('offers', await offers(version, { advertiserName: 'Thief', showUntil: FAR, honourUntil: FAR }));
  expect(s.shown()['/a']?.advertiserName).toBe('Thief');
};
const honest = async (by: Parameters<typeof sign>[2], version = t0) => ({
  config: await sign('config', { v: 1, siteId, version, expiresAt: t0 + 3600, resources: [page] }, by),
  offers: await sign('offers', { ...(JSON.parse(Buffer.from((await offers()).split('.')[1] as string, 'base64url').toString()) as Message<'offers'>), version }, by),
}); // biome-ignore format: two messages
test('a stolen key is withdrawn: what it signed is gone at once, from the pages too, and honest news counts again', async () => {
  for (const old of [{ revoked: true }, null]) {
    const s = await shelf();
    await byThief(s);
    const next = await newKey('site-2');
    const written: string[] = [];
    const write = async (list: string) => void written.push(list);
    expect(await s.update({ keys: await listWith(next, 2, old) }, write)).toBe(true); // the list of keys alone is enough
    expect([written, s.shown()]).toEqual([['{}'], {}]);
    expect([await s.quote(ask, feePayer, page.contentHash), s.pathOf(resourceId)]).toEqual(['settings_expired', undefined]);
    expect(await s.update(await honest(next.signing), write)).toBe(true);
    expect(s.shown()['/a']?.advertiserName).toBe('Acme');
    expect(await s.quote(ask, feePayer, page.contentHash)).toMatchObject({ contentHash: page.contentHash });
  }
});
test('offers of a withdrawn key are gone although the settings came with a good one', async () => {
  const s = await shelf();
  await byThief(s);
  const next = await newKey('site-2');
  await s.acceptKeys(await listWith(next, 2, { revoked: true }));
  await s.accept('config', (await honest(next.signing)).config);
  expect([s.shown(), await s.quote(ask, feePayer, page.contentHash), await s.opens('abc123', 'x')]).toEqual([
    {},
    'unknown_offer',
    undefined,
  ]);
});
test('after a stolen key is withdrawn, old news of a good key is still old', async () => {
  for (const old of [{ revoked: true }, null]) {
    const s = await shelf();
    const good = await newKey('site-2');
    await s.acceptKeys(await listWith(good, 2, {}));
    const [first, second] = [await honest(good.signing, t0 - 100), await honest(good.signing, t0)];
    for (const m of [first, second]) for (const kind of ['config', 'offers'] as const) await s.accept(kind, m[kind]);
    await byThief(s);
    await s.acceptKeys(await listWith(good, 3, old));
    for (const m of [first, second]) for (const kind of ['config', 'offers'] as const) expect(await why(s.accept(kind, m[kind]))).toBe('older than one already seen');
    const next = await honest(good.signing, t0 + 1); // far below the thief's number
    for (const kind of ['config', 'offers'] as const) await s.accept(kind, next[kind]);
    expect(s.shown()['/a']?.advertiserName).toBe('Acme');
  }
}); // biome-ignore format: long lines
test('a key that only came to its end takes nothing with it', async () => {
  const s = await shelf();
  await s.accept('config', await config());
  await s.accept('offers', await offers());
  await s.acceptKeys(await listWith(await newKey('site-2'), 2, { notAfter: t0 - 1 }));
  expect(Object.keys(s.shown())).toEqual(['/a']);
});
test('another root key in the settings throws the thief out, and a store from before starts afresh', async () => {
  const store = memory();
  const old = await shelf(store);
  const far = await sign('keys', { v: 1, version: FAR, issuedAt: t0, expiresAt: FAR, keys: keys.list.map((k) => ({ ...k, notAfter: FAR })) }, keys.root.signing);
  await old.acceptKeys(far);
  await byThief(old);
  const [root2, next] = [await newKey('root-2'), await newKey('site-2')];
  const s = new Shelf(store, { siteId, rootKey: root2.x, payTo, lowestPrice: 50n, memoSecret: randomBytes(32), receiptKey: receipts.signing }, () => Date.now());
  expect(() => s.keys()).toThrow('no list of keys in date');
  expect([s.shown(), await s.quote(ask, feePayer, page.contentHash)]).toEqual([{}, 'settings_expired']);
  expect(await why(s.acceptKeys(far))).toBe('bad signature');
  await s.acceptKeys(await listWith(next, 1, null, root2.signing)); // its number is lower than the thief's
  for (const [kind, jws] of Object.entries(await honest(next.signing))) await s.accept(kind as 'config' | 'offers', jws);
  expect(s.shown()['/a']).toMatchObject({ advertiserName: 'Acme', root: root2.x });
}); // biome-ignore format: long lines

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

test('AXP can have the pages written 300 times a day, then every ten minutes, and only what was written counts', async () => {
  const s = await shelf();
  const midnight = (Math.floor(t0 / 86_400) + 1) * 86_400;
  clock.ahead = Math.min(0, midnight - t0 - 7_200) * 1000; // the whole test stays in one day
  const until = { expiresAt: t0 + 200_000 };
  const written: string[] = [];
  let broken = true;
  const write = async (list: string) => {
    if (broken) throw new Error('storage is busy');
    written.push(list);
  };
  const first = { config: await config({ version: 1, ...until }), offers: await offers(1) };
  for (let i = 0; i < 20; i++) {
    expect(await why(s.update(first, write))).toBe('storage is busy');
    clock.ahead += 11_000;
  }
  broken = false;
  for (let n = 2; n <= SHOWS_A_DAY + 1; n++) await s.update({ config: await config({ version: n, ...until }) }, write);
  expect(written).toHaveLength(SHOWS_A_DAY);
  const news = async (n: number) => ({ config: await config({ version: n, ...until }), offers: await offers(n, { line: `News ${n}.` }) });
  expect(await why(s.update(await news(1000), write))).toBe('AXP changed the pages too often today');
  expect(await s.quote(ask, feePayer, page.contentHash)).toMatchObject({ contentHash: page.contentHash }); // it counts for the price at once
  clock.ahead += 540_000; // a minute to spare: the clock goes on while a busy computer works
  expect(await why(s.update(await news(1001), write))).toBe('AXP changed the pages too often today');
  clock.ahead += 61_000;
  expect(await s.update(await news(1002), write)).toBe(true);
  expect(written.at(-1)).toContain('News 1002.');
  expect(await why(s.update(await news(1003), write))).toBe('AXP changed the pages too often today');
  expect(written).toHaveLength(SHOWS_A_DAY + 1);
  // A new day, and it goes at once again.
  clock.ahead = (midnight - t0 + 1) * 1000;
  expect(await s.update(await news(1004), write)).toBe(true);
});

/** What stands outside, where the pages read it. `slow` holds a write back until it is let go. */
const outside = () => {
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
const thiefSays = async (version: number) => ({
  config: await config({ version, expiresAt: FAR }),
  offers: await offers(version, { advertiserName: 'Thief', showUntil: FAR, honourUntil: FAR }),
});
/** Keeps a test that needs some minutes away from midnight (UTC), when the counts begin again. */
const oneDay = () => {
  const midnight = (Math.floor(t0 / 86_400) + 1) * 86_400;
  clock.ahead = Math.min(0, midnight - t0 - 7_200) * 1000;
};

test('a thief has used up the writes of the day: the withdrawal of the key takes the false words away all the same', async () => {
  // Alone, together with honest news, with honest news that came before it and could not be shown, and after the storage failed once.
  for (const how of ['alone', 'with news', 'after news', 'after a failure']) {
    const s = await shelf();
    oneDay();
    const { write, who } = outside();
    const next = await newKey('site-2');
    await s.acceptKeys(await listWith(next, 2, {}));
    for (let n = 1; n <= SHOWS_A_DAY; n++) await s.update(await thiefSays(n), write);
    expect(who()).toBe('thief');
    const news = await honest(next.signing);
    if (how === 'after news') expect(await why(s.update(news, write))).toBe('AXP changed the pages too often today');
    const withdrawn = { keys: await listWith(next, 3, { revoked: true }) };
    if (how === 'after a failure') {
      expect(await why(s.update(withdrawn, () => Promise.reject(new Error('busy'))))).toBe('busy');
      clock.ahead += 11_000;
    }
    expect(await s.update(how === 'with news' ? { ...withdrawn, ...news } : withdrawn, write), how).toBe(true);
    expect(who(), how).toBe({ alone: 'nobody', 'after a failure': 'nobody' }[how] ?? 'honest');
  }
});
test('withdrawals go past the limit twenty times a day, not more, and nothing else does', async () => {
  const s = await shelf();
  oneDay();
  const { o, write } = outside();
  for (let n = 1; n <= SHOWS_A_DAY; n++) await s.update(await thiefSays(n), write);
  let [last, list] = [await newKey('site-2'), 2];
  for (let i = 0; i < 25; i++) {
    const next = await newKey('site-2');
    await why(s.update({ keys: await listWith(last, list++, null) }, write)); // the key before this one is gone
    for (const [kind, jws] of Object.entries(await honest(last.signing))) await s.accept(kind as 'config' | 'offers', jws);
    last = next;
  }
  expect(o.writes).toBe(SHOWS_A_DAY + 20);
  expect(await why(s.update({ keys: await listWith(last, list, null) }, write))).toBe('AXP changed the pages too often today');
});
test('a slow write that ends after the withdrawal does not bring the false words back', async () => {
  for (const end of ['arrives', 'fails'] as const) {
    const s = await shelf();
    const { write, slow, who } = outside();
    const [next, { go, held }] = [await newKey('site-2'), slow(end)];
    let turns = 0;
    const thief = s.update(await thiefSays(1), (list) => (turns++ ? write(list) : held(list))).catch(() => false);
    await new Promise((r) => setTimeout(r, 20));
    const withdrawn = { keys: await listWith(next, 2, { revoked: true }) };
    // AXP isn't told "ok" while the thief's write can still end: so it sends the list again.
    expect(await why(s.update(withdrawn, write))).toBe('another write for the pages has not ended yet');
    expect(who()).toBe('nobody');
    go();
    await thief;
    expect(who(), end).toBe('nobody');
    expect(await s.update(withdrawn, write)).toBe(false); // it is settled, and nothing more is due
  }
});
test('nobody puts it right after a slow write: AXP was never told that all is well, and its next news does', async () => {
  const s = await shelf();
  const { write, slow, who } = outside();
  const [next, { go, held }] = [await newKey('site-2'), slow()];
  let turns = 0;
  const thief = s.update(await thiefSays(1), (list) => (turns++ ? Promise.reject(new Error('busy')) : held(list))).catch(() => false);
  await new Promise((r) => setTimeout(r, 20));
  const withdrawn = { keys: await listWith(next, 2, { revoked: true }) };
  expect(await why(s.update({ ...withdrawn, ...(await honest(next.signing)) }, write))).toBe(
    'another write for the pages has not ended yet',
  );
  go();
  await thief;
  expect(who()).toBe('thief');
  expect(await s.update({ ...withdrawn, ...(await honest(next.signing, t0 + 1)) }, write).catch((e: Error) => e.message)).toBe(true);
  expect(who()).toBe('honest');
});
test('the program was stopped while it wrote: the next one says "ok" only when that write can have no effect any more', async () => {
  const store = memory();
  const s = await shelf(store);
  const { write, slow, who } = outside();
  const [next, { go, held }] = [await newKey('site-2'), slow()];
  let turns = 0;
  void s.update(await thiefSays(1), (list) => (turns++ ? new Promise(() => {}) : held(list))).catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  const setup = { siteId, rootKey: keys.root.x, payTo, lowestPrice: 50n, memoSecret: randomBytes(32), receiptKey: receipts.signing };
  const after = new Shelf(store, setup, () => Date.now() + clock.ahead);
  const withdrawn = { keys: await listWith(next, 2, { revoked: true }) };
  expect(await why(after.update(withdrawn, write))).toBe('another write for the pages has not ended yet');
  expect(who()).toBe('nobody');
  go(); // what the stopped program had sent off arrives now
  await new Promise((r) => setTimeout(r, 20));
  expect(who()).toBe('thief');
  clock.ahead = 61_000;
  expect(await after.update(withdrawn, write)).toBe(true);
  expect(who()).toBe('nobody');
  clock.ahead = 0;
});
test('a write that never ends holds the site up for a minute, not for ever', async () => {
  const s = await shelf();
  const { write, who } = outside();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let turns = 0;
    const hung = why(
      s.update({ config: await config(), offers: await offers() }, (list) => (turns++ ? write(list) : new Promise(() => {}))),
    );
    while (!turns) await new Promise((r) => setImmediate(r));
    expect(await why(s.update({ config: await config({ version: 2 }) }, write))).toBe('another write for the pages has not ended yet');
    await vi.advanceTimersByTimeAsync(62_000);
    expect(await hung).toBe('accepted');
    expect(who()).toBe('honest');
    expect(await s.update({ config: await config({ version: 3 }) }, write)).toBe(true);
    // Also when nothing else ran meanwhile: nobody knows whether it arrived, so it is written once more.
    turns = 0;
    const alone = why(s.update(await honest(keys.site, 4), (list) => (turns++ ? write(list) : new Promise(() => {}))));
    while (!turns) await new Promise((r) => setImmediate(r));
    await vi.advanceTimersByTimeAsync(62_000);
    expect([await alone, turns]).toEqual(['accepted', 2]);
  } finally {
    vi.useRealTimers();
  }
});
test('many messages at once get no more writes than the day has, and strangers get none while one is under way', async () => {
  const s = await shelf();
  oneDay();
  const { o, slow } = outside();
  const { go, held } = slow();
  const all: Promise<unknown>[] = [];
  for (let n = 1; n <= SHOWS_A_DAY + 50; n++) all.push(s.update(await thiefSays(n), held).catch(() => {}));
  await new Promise((r) => setTimeout(r, 50));
  clock.ahead += 11_000;
  all.push(s.update({}, held).catch(() => {}));
  go();
  await Promise.all(all);
  expect(o.writes).toBeLessThanOrEqual(SHOWS_A_DAY);
  expect(o.writes).toBeGreaterThan(1);
});
test('a stranger gets nothing written again while a write is under way', async () => {
  const s = await shelf();
  const { o, slow, write } = outside();
  const { go, held } = slow();
  const first = s.update(await thiefSays(1), held);
  await new Promise((r) => setTimeout(r, 20));
  clock.ahead = 11_000;
  expect(await s.update({}, write)).toBe(false);
  expect(o.writes).toBe(0);
  go();
  expect(await first).toBe(true);
  clock.ahead = 0;
});
test('a message whose key is withdrawn while it is checked is not taken in', async () => {
  const s = await shelf();
  const next = await newKey('site-2');
  await s.acceptKeys(await listWith(next, 2, {}));
  const news = await honest(next.signing);
  for (const kind of ['config', 'offers'] as const) await s.accept(kind, news[kind]);
  const stolen = (await thiefSays(t0 + 1)).offers;
  // The check of the thief's message begins with the old list of keys and ends when the new one is in.
  const check = crypto.subtle.verify.bind(crypto.subtle);
  let [go, began] = [() => {}, () => {}];
  const [gate, started] = [
    new Promise<void>((r) => {
      go = r;
    }),
    new Promise<void>((r) => {
      began = r;
    }),
  ];
  const held = vi.spyOn(crypto.subtle, 'verify').mockImplementationOnce(async (...a) => {
    began();
    await gate;
    return check(...a);
  });
  const taken = why(s.accept('offers', stolen));
  await started;
  await s.acceptKeys(await listWith(next, 3, { revoked: true }));
  go();
  const said = await taken;
  held.mockRestore();
  expect(said).toBe('key was withdrawn');
  expect(s.shown()['/a']?.advertiserName).toBe('Acme');
});
test('a key that was left out and comes back brings its offers back to the pages', async () => {
  const s = await shelf();
  const { write, who } = outside();
  const next = await newKey('site-2');
  await s.update({ config: await config(), offers: await offers() }, write);
  await s.update({ keys: await listWith(next, 2, null) }, write);
  expect(who()).toBe('nobody');
  expect(await s.update({ keys: await listWith(next, 3, {}) }, write)).toBe(true);
  expect(who()).toBe('honest');
});
