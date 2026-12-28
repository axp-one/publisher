// Somebody has stolen the key with which AXP signs settings and offers, or sits inside AXP. What they can do to a site, and how it ends.

import { randomBytes } from 'node:crypto';
import { newKey, sign } from '@axp/core';
import { BELIEVED, SHOWS_A_DAY, Shelf } from '@axp/paywall/shelf';
import { expect, test, vi } from 'vitest';
import { address } from '../fixtures.ts';
import { memory, why } from '../memory.ts';
import {
  again,
  ask,
  byThief,
  clock,
  config,
  FAR,
  feePayer,
  honest,
  keys,
  listWith,
  offers,
  oneDay,
  outside,
  page,
  payTo,
  receipts,
  resourceId,
  shelf,
  siteId,
  t0,
  thiefSays,
} from '../shelf-kit.ts';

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
test('after an update from a version before 0.3.3 nothing is sold until AXP sends news, and the list of keys starts afresh', async () => {
  const store = memory();
  const s = await shelf(store);
  const next = await newKey('site-2');
  await s.accept('config', await config());
  await s.accept('offers', await offers());
  // What such a version kept: neither who signed a message, nor which root key had signed the list.
  for (const kind of ['config', 'offers']) {
    const { by: _, ...head } = store.get<{ by: string }>(kind) as { by: string };
    store.put(kind, head);
  }
  for (const k of [...store.data.keys()]) if (k.includes('/by/') || k === 'keys/root') store.delete(k);
  const setup = { siteId, rootKey: keys.root.x, payTo, lowestPrice: 50n, memoSecret: randomBytes(32), receiptKey: receipts.signing };
  const after = new Shelf(store, setup, () => Date.now());
  expect([after.shown(), await after.quote(ask, feePayer, page.contentHash)]).toEqual([{}, 'settings_expired']);
  // Known, and said in the README: until AXP's list of today arrives, an older one that hasn't come to its end counts too. Then it doesn't any more.
  await after.acceptKeys(keys.jws);
  await after.accept('config', await config());
  await after.accept('offers', await offers());
  const { write, who } = outside();
  expect(await after.update({ keys: await listWith(next, 5, { revoked: true }), ...(await honest(next.signing)) }, write)).toBe(true);
  expect(who()).toBe('honest');
  expect(await why(after.acceptKeys(keys.jws))).not.toBe('accepted');
  expect(await why(after.accept('offers', await offers(t0 + 5)))).not.toBe('accepted');
});
test('one refused write, then a stranger who comes back again and again while the program is stopped in between: it settles within two minutes', async () => {
  for (const gap of [12, 50]) {
    const store = memory();
    let s = await shelf(store);
    oneDay();
    const { write, o, who } = outside();
    expect(await why(s.update(await honest(keys.site), () => Promise.reject(new Error('busy'))))).toBe('busy');
    let waited = 0;
    for (; store.get('unshown') && waited < 600; waited += gap) {
      clock.ahead += gap * 1000;
      s = again(store); // Cloudflare forgets an object that nobody asks for some seconds
      await why(s.update({}, write));
    }
    expect(waited, `every ${gap} seconds`).toBeLessThanOrEqual(120);
    expect(o.writes).toBeLessThanOrEqual(6);
    expect(who()).toBe('honest');
    s = again(store);
    expect(await why(s.update({ keys: keys.jws, ...(await honest(keys.site, t0 + 1)) }, write))).toBe('accepted'); // AXP hears "ok" again
  }
});

test('thief and honest news in random order, with slow and refused writes and programs that are stopped: the pages end right every time', async () => {
  const next = await newKey('site-2');
  const [both, gone] = [await listWith(next, 2, {}), await listWith(next, 3, { revoked: true })];
  const news = [
    ...(await Promise.all([1, 2, 3, 4].map((i) => thiefSays(1000 + i)))),
    ...(await Promise.all([1, 2, 3, 4].map((i) => honest(next.signing, 2000 + i)))),
  ];
  let seed = 7; // the same orders every time
  const random = (to: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return (seed / 2_147_483_648) * to;
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
  };
  let stopped = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    for (let run = 0; run < 1500; run++) {
      vi.setSystemTime(t0 * 1000);
      clock.ahead = 0;
      const store = memory();
      let pages = '{}';
      let flying = 0;
      const start = () => {
        const life = { on: true };
        const own = {
          ...store,
          put: (k: string, x: unknown) => void (life.on && store.put(k, x)),
          delete: (k: string) => life.on && store.delete(k),
        };
        const write = async (list: string) => {
          if (!life.on) return new Promise<void>(() => {});
          const [takes, end] = [random(1) < 0.5 ? random(300) : random(50_000), random(1)];
          flying++;
          await new Promise((r) => setTimeout(r, takes));
          flying--;
          if (end < 0.12) throw new Error('refused');
          pages = list; // also when the program that sent it is no longer there
          if (end < 0.24) throw new Error('no answer');
        };
        return { life, write, s: again(own as typeof store) };
      };
      let now = start();
      await now.s.acceptKeys(both);
      const order = [...news, { keys: gone }].map((m) => ({ m, at: random(1) })).sort((a, b) => a.at - b.at);
      for (const { m } of order) {
        void now.s.update(m, now.write).catch(() => {});
        await settle();
        if (random(1) < 0.25) {
          stopped++;
          now.life.on = false;
          now = start();
        }
        await vi.advanceTimersByTimeAsync(random(1) < 0.5 ? random(800) : random(20_000));
        await settle();
      }
      // AXP sends its list again until the site says that all is well.
      for (let tries = 0; store.get('unshown') && tries < 12; tries++) {
        let open = true;
        void now.s.update({ keys: gone }, now.write).catch(() => {}).finally(() => (open = false)); // biome-ignore format: one line
        for (let k = 0; open && k < 200; k++) {
          await vi.advanceTimersByTimeAsync(1000);
          await settle();
        }
        await vi.advanceTimersByTimeAsync(61_000);
      }
      for (let k = 0; flying && k < 130; k++) await vi.advanceTimersByTimeAsync(1000);
      expect([store.get('unshown'), pages], `order ${run}`).toEqual([undefined, JSON.stringify(now.s.shown())]);
      expect(pages).not.toContain('Thief');
    }
  } finally {
    vi.useRealTimers();
  }
  expect(stopped).toBeGreaterThan(3000);
}, 60_000);
