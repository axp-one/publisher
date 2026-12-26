// The rules of the data page, without Cloudflare: what stands there and what is for sale, also when everything stops half way.

import { randomUUID } from 'node:crypto';
import { type Draft, type FrontPages, keptFrontPages, NO_DRAFT, type PageAtAxp, sha256 } from '@axp/core';
import { LIMITS, type Outside, type Said, Workbench } from '@axp/paywall/workbench';
import { describe, expect, test } from 'vitest';
import type { Live, Looked } from '../packages/paywall/src/live.ts';
import { memory } from './memory.ts';

const DAY = 86_400_000;
const MINUTE = 60_000;
const [A, B] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const ANN = 'ann@acme.example';
const BOB = 'bob@acme.example';
const bytes = (s: string) => new TextEncoder().encode(s);
const draft = (title: string, over: Partial<Draft> = {}): Draft => ({ ...NO_DRAFT, title, text: `About ${title}.`, ...over });
class Killed extends Error {}

/** Everything outside of the object. `kill` stops the program at the n-th step outside, before or after the step has happened. */
function world(o: { pages?: PageAtAxp[]; front?: FrontPages; list?: Record<string, string>; files?: Record<string, string> } = {}) {
  const w = {
    now: Date.UTC(2026, 11, 23, 9),
    store: memory(),
    files: new Map<string, string>(Object.entries(o.files ?? {})),
    front: o.front as FrontPages | undefined,
    old: o.list as Record<string, string> | undefined,
    sale: undefined as { rev: number; pages: Record<string, string> } | undefined,
    axp: { pages: o.pages ?? [page(A, '/a'), page(B, '/b')], knows: undefined as Record<string, string> | undefined },
    alarm: 0,
    settings: 'wallet 1',
    company: undefined as { name: string; url: string } | undefined,
    logged: [] as string[],
    fail: new Set<string>(),
    steps: [] as string[],
    kill: undefined as { at: number; after: boolean } | undefined,
    dead: false,
    /** The publisher's own site: what it says, and what it was asked. */
    site: ((_: Live, key) =>
      key === undefined
        ? { why: 'refused', status: 401 }
        : { body: bytes('{"price":1}'), type: 'application/json', fields: ['price'] }) as (live: Live, key: string | undefined) => Looked,
    asked: [] as { address: string; key: string | undefined }[],
    own: ['data.acme.example'] as string[] | null,
    live: [] as string[],
    /** Called at each step, to do something in between. */
    between: undefined as ((step: string) => unknown) | undefined,
    bench: undefined as unknown as Workbench,
  };
  const step = async <T>(name: string, work: () => T): Promise<T> => {
    if (w.dead) return new Promise(() => {});
    w.steps.push(name);
    const dies = w.kill?.at === w.steps.length;
    if (dies && !w.kill?.after) return die();
    await w.between?.(name);
    if (w.fail.has(name)) throw new Error(`secret words of ${name}`);
    const r = work();
    if (dies) return die();
    return r;
  };
  let died: () => void;
  let death: Promise<never>;
  const live = () => {
    death = new Promise<never>((_, no) => {
      died = () => no(new Killed());
    });
    death.catch(() => {});
  };
  const die = () => {
    w.dead = true;
    died();
    return new Promise<never>(() => {});
  };
  const outside: Outside = {
    now: () => w.now,
    alarm: (at) => { w.alarm = at; },
    id: randomUUID,
    get settings() { return w.settings; },
    putFile: (hash, body) => step('putFile', () => void w.files.set(hash, new TextDecoder().decode(body))),
    deleteFile: (hash) => step('deleteFile', () => void w.files.delete(hash)),
    putFront: (p) => step('putFront', () => { w.front = structuredClone(p); }),
    oldFront: async () => structuredClone(w.front ?? {}),
    oldList: async () => structuredClone(w.old ?? {}),
    oldFile: async (hash) => (w.files.has(hash) ? { size: w.files.get(hash)?.length ?? 0, type: 'text/csv' } : null),
    deleteOldList: () => step('deleteOldList', () => { w.old = undefined; }),
    sell: (rev, pages, live) => step('sell', () => { if (rev > (w.sale?.rev ?? -1)) { w.sale = { rev, pages: structuredClone(pages) }; w.live = live; } }),
    look: (live, key) => step('look', () => { w.asked.push({ address: live.address, key }); return w.site(live, key); }),
    get own() { return w.own; },
    get company() { return w.company; },
    tellAxp: () => step('tellAxp', () => { w.axp.knows = structuredClone(w.sale?.pages); return { code: 'told', rev: w.sale?.rev as number }; }),
    pagesAtAxp: () => step('pagesAtAxp', () => structuredClone(w.axp.pages)),
    log: (what) => void w.logged.push(what),
  }; // biome-ignore format: a small world
  const start = () => {
    live(); w.dead = false; w.kill = undefined; w.bench = new Workbench(w.store, outside); }; // biome-ignore format: one thing
  start();
  const race = <T>(p: Promise<T>) => Promise.race([p, death]);
  const ask = (what: string, body: object = {}, who = ANN): Promise<Said> => race(w.bench.ask(who, what, JSON.stringify(body)));
  const upload = (page: string, text: string, over: object = {}, who = ANN) =>
    race(w.bench.upload(who, { page, name: 'data.csv', rows: 3, type: 'text/csv', ...over }, bytes(text)));
  /** Lets the alarm ring until nothing is due, or n times. */
  const settle = async (n = 5) => {
    for (let i = 0; i < n; i++) {
      w.now = Math.max(w.now, w.alarm);
      if (w.alarm > w.now + MINUTE) break;
      await race(w.bench.wake());
      if (w.alarm > w.now + MINUTE) break;
    }
  };
  const put = async (id: string, title: string, text: string, who = ANN) => {
    const up = await upload(id, text, {}, who);
    expect(up.code).toBe('ok');
    const { now } = await ask('page', { page: id });
    return ask('publish', { page: id, draft: draft(title), file: up.file, base: now, check: 'compared' }, who);
  };
  const view = async (id: string) => {
    const all = (await ask('all')) as unknown as { pages: { id: string; state: string; why?: string; now?: number; file?: { id: string; gone?: number }; title: string }[] };
    return all.pages.find((p) => p.id === id) as (typeof all.pages)[0];
  }; // biome-ignore format: one question
  return { w, start, ask, upload, settle, put, view, race };
}
const page = (id: string, path: string): PageAtAxp => ({ id, path, title: `Page ${path}`, price: '10000' });
async function ready(o: Parameters<typeof world>[0] = {}) {
  const x = world(o);
  await x.ask('take_over');
  await x.ask('all');
  expect(await x.ask('company', { name: 'Acme', url: 'https://acme.example/' })).toEqual({ code: 'ok' });
  await x.settle();
  return x;
}

describe('publishing', () => {
  test('first the free page, then what is for sale, then AXP; and the screen says what is true', async () => {
    const { w, ask, put, settle, view } = await ready();
    expect(await view(A)).toMatchObject({ state: 'draft', title: 'Page /a' });
    w.steps.length = 0;
    expect(await put(A, 'Coffee', 'a,b\n1,2\n')).toEqual({ code: 'ok' });
    expect(await view(A)).toMatchObject({ state: 'going', title: 'Coffee' });
    expect(w.sale?.pages).toEqual({});
    await settle();
    expect(w.steps.filter((s) => s !== 'pagesAtAxp')).toEqual(['putFile', 'putFront', 'sell', 'tellAxp']);
    const hash = await sha256('a,b\n1,2\n');
    expect(w.front?.['/a']).toMatchObject({ id: A, title: 'Coffee', from: { name: 'Acme' } });
    expect(keptFrontPages.safeParse(w.front).success).toBe(true);
    expect([w.sale?.pages, w.axp.knows]).toEqual([{ [A]: hash }, { [A]: hash }]);
    expect((await view(A)).state).toBe('going'); // two minutes until every visitor sees it
    w.now += 2 * MINUTE;
    expect((await view(A)).state).toBe('live');
    // Later changes go the same way, and another page is not touched.
    await put(B, 'Tea', 'x');
    expect((await view(A)).state).toBe('live');
    const { entries } = (await ask('history')) as unknown as { entries: { what: string; by: string }[] };
    expect(entries.map((e) => [e.what, e.by])).toEqual([
      ['published', ANN],
      ['published', ANN],
      ['company', ANN],
    ]);
  });
  test('wrong text, no company, no file or somebody else’s number is refused, and nothing changes', async () => {
    const x = world();
    await x.ask('take_over');
    await x.ask('all');
    const up = await x.upload(A, 'x');
    const go = (over: object) => x.ask('publish', { page: A, draft: draft('Coffee'), file: up.file, check: 'compared', ...over });
    expect(await go({})).toEqual({ code: 'no_company' });
    expect((await x.ask('company', { name: 'Acme', url: 'javascript:alert(1)' })).code).toBe('text');
    await x.ask('company', { name: 'Acme', url: 'https://acme.example/' });
    expect(await go({ file: undefined })).toEqual({ code: 'no_file' });
    expect(await go({ file: randomUUID() })).toEqual({ code: 'no_file' });
    expect(await go({ page: B })).toEqual({ code: 'no_file' }); // a file belongs to one page: a dear one must not be sold on a cheap one
    expect(await go({ page: randomUUID() })).toEqual({ code: 'no_such_page' });
    expect(await x.ask('save', { page: randomUUID(), draft: draft('Coffee') })).toEqual({ code: 'no_such_page' });
    expect(await x.upload(randomUUID(), 'x')).toEqual({ code: 'no_such_page' });
    expect(await go({ draft: draft('') })).toMatchObject({ code: 'text', issues: [{ at: ['title'] }] });
    expect(await go({ extra: 1 })).toEqual({ code: 'not_readable' });
    expect(await go({ check: 'fine' })).toEqual({ code: 'not_readable' });
    expect(await x.ask('constructor')).toEqual({ code: 'unknown' });
    expect([x.w.front, x.w.sale]).toEqual(
      [undefined, expect.objectContaining({ pages: {} })].map((v, i) => (i === 1 && !x.w.sale ? undefined : v)),
    );
    expect((await x.view(A)).state).toBe('draft');
  });
  test('only the text: the same file stays, and a stopped page stays stopped', async () => {
    const { w, ask, put, settle, view } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    const sold = w.sale?.pages;
    expect(await ask('publish', { page: A, draft: draft('Coffee 2'), base: (await view(A)).now, check: 'compared' })).toEqual({
      code: 'ok',
    });
    await settle();
    expect([w.front?.['/a']?.title, w.sale?.pages]).toEqual(['Coffee 2', sold]);
    await ask('stop', { page: A });
    await ask('publish', { page: A, draft: draft('Coffee 3'), base: (await view(A)).now, check: 'compared' });
    await settle();
    expect([w.front?.['/a']?.title, w.sale?.pages, (await view(A)).state]).toEqual(['Coffee 3', {}, 'stopped']);
    // New data sells again.
    await put(A, 'Coffee 4', 'y');
    await settle();
    expect(w.sale?.pages).toEqual({ [A]: await sha256('y') });
  });
  test('two people: the second one is told, keeps the draft, and neither sees the other’s draft', async () => {
    const { ask, put, settle, upload, view } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    const base = (await view(A)).now;
    const file = (await upload(A, 'bob', {}, BOB)).file;
    await ask('save', { page: A, draft: draft('Bob'), file, base }, BOB);
    await ask('save', { page: A, draft: draft('Ann'), base });
    expect(((await ask('page', { page: A })).draft as { draft: Draft }).draft.title).toBe('Ann');
    await ask('publish', { page: A, draft: draft('Ann'), base, check: 'compared' });
    expect((await ask('page', { page: A })).draft).toBeUndefined();
    expect(await ask('publish', { page: A, draft: draft('Bob'), file, base, check: 'compared' }, BOB)).toMatchObject({
      code: 'other_version',
      by: ANN,
    });
    expect(((await ask('page', { page: A }, BOB)).draft as { draft: Draft } | undefined)?.draft.title).toBe('Bob');
    expect((await view(A)).title).toBe('Ann');
    expect(await ask('save', { page: B, draft: draft('Bob'), file }, BOB)).toEqual({ code: 'no_file' });
  });
  test('two pages at one path, or more text than the storage may hold, are refused', async () => {
    const { w, ask, put, settle, upload } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    w.axp.pages = [page(A, '/new'), page(B, '/a')];
    w.now += 2 * MINUTE;
    const file = (await upload(B, 'y')).file;
    expect(await ask('publish', { page: B, draft: draft('Tea'), file, check: 'compared' })).toEqual({ code: 'path_taken', path: '/a' });
    w.now += 2 * MINUTE;
    w.axp.pages = [page(A, '/a'), page(B, '/b')];
    const long = { text: Array.from({ length: 40 }, () => 'x'.repeat(2_900)).join('\n\n') };
    expect(await ask('publish', { page: A, draft: draft('Coffee', long), base: 1, check: 'counted' })).toEqual({ code: 'ok' });
    expect(await ask('publish', { page: B, draft: draft('Tea', long), file, check: 'compared' })).toEqual({ code: 'text_too_long' });
  });
});

describe('stopping, taking down, deleting, putting back', () => {
  test('stop: off sale before the answer, without a write to the storage, also when AXP and the storage are down', async () => {
    const { w, ask, put, settle, view } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    w.fail = new Set(['putFront', 'tellAxp', 'pagesAtAxp']);
    w.steps.length = 0;
    expect(await ask('stop', { page: A })).toEqual({ code: 'ok' });
    expect([w.sale?.pages, w.steps]).toEqual([{}, ['sell']]);
    expect((await view(A)).state).toBe('stopped');
    w.steps.length = 0;
    expect(await ask('stop', { page: A })).toEqual({ code: 'ok' }); // twice is nothing new
    expect(w.steps).toEqual([]);
    w.fail.clear();
    await settle();
    expect(w.axp.knows).toEqual({});
    await ask('start', { page: A });
    await settle();
    expect(w.sale?.pages).toEqual({ [A]: await sha256('x') });
  });
  test('stop says when it could not reach the shelf, and does it as soon as it can', async () => {
    const { w, ask, put, settle } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    w.fail = new Set(['sell']);
    expect(await ask('stop', { page: A })).toEqual({ code: 'trying' });
    w.fail.clear();
    await settle();
    expect(w.sale?.pages).toEqual({});
  });
  test('stop while a new version is on its way: it arrives and is not sold', async () => {
    for (const at of ['putFront', 'sell', 'tellAxp']) {
      const { w, ask, put, settle, view } = await ready();
      await put(A, 'Coffee', 'x');
      let once = true;
      w.between = async (step) => {
        if (step !== at || !once) return;
        once = false;
        expect((await ask('stop', { page: A })).code).toBe('ok');
      };
      await settle();
      expect([at, once, w.front?.['/a']?.title, w.sale?.pages, w.axp.knows, (await view(A)).state]).toEqual([
        at,
        false,
        'Coffee',
        {},
        {},
        'stopped',
      ]);
    }
  });
  /** Holds the next step of that name until `go` is called. */
  const hold = (w: ReturnType<typeof world>['w'], name: string) => {
    const [reached, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    w.between = (step) => {
      if (step !== name) return;
      w.between = undefined;
      reached.resolve();
      return gate.promise;
    };
    return { reached: reached.promise, go: gate.resolve };
  };
  test('stop or take down while an older version is still being written: that one doesn’t start the sale either', async () => {
    for (const what of ['stop', 'down']) {
      const { w, ask, put, upload, settle, view } = await ready();
      await put(A, 'One', '1');
      await settle();
      const { file } = await upload(A, '2');
      const now = async () => (await view(A)).now;
      await ask('publish', { page: A, draft: draft('Two'), file, base: await now(), check: 'compared' });
      const writing = hold(w, 'putFront');
      const ringing = w.bench.wake();
      await writing.reached;
      expect((await ask('publish', { page: A, draft: draft('Three'), base: await now(), check: 'counted' })).code).toBe('ok');
      expect(await ask(what, { page: A })).toEqual({ code: 'ok' });
      writing.go();
      await ringing;
      await settle();
      if (what === 'down') await ask('publish', { page: A, draft: draft('Four'), base: await now(), check: 'counted' });
      await settle();
      expect([what, w.sale?.pages, (await view(A)).state]).toEqual([what, {}, 'stopped']);
    }
  });
  test('stop on a day when the storage takes nothing, and Site was silent for a moment: it gets there, and the screen doesn’t say so before', async () => {
    const { w, ask, put, settle, view } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    await put(B, 'Tea', 'y');
    w.fail = new Set(['putFront', 'sell']);
    expect(await ask('stop', { page: A })).toEqual({ code: 'trying' });
    expect((await view(A)).state).toBe('stopping');
    await w.bench.wake();
    expect((await view(A)).state).toBe('stopping');
    w.fail = new Set(['putFront']);
    await w.bench.wake();
    expect([w.sale?.pages, (await view(A)).state, (await view(B)).why]).toEqual([{}, 'stopped', 'storage']);
  });
  test('the old file deleted while new data is on its way: the old goes off sale at once, the new is sold when it stands there', async () => {
    const { w, ask, put, settle, view } = await ready();
    await put(A, 'Old', 'old');
    await settle();
    const file = (await view(A)).file?.id;
    await put(A, 'New', 'new');
    expect(await ask('delete', { page: A, file })).toEqual({ code: 'ok' });
    expect(w.sale?.pages).toEqual({});
    await settle();
    expect(w.sale?.pages).toEqual({ [A]: await sha256('new') });
  });
  test('take down: off sale at once, then off the website, and publishing brings it back', async () => {
    const { w, ask, put, settle, view } = await ready();
    await put(A, 'Coffee', 'x');
    await put(B, 'Tea', 'y');
    await settle();
    expect(await ask('down', { page: A })).toEqual({ code: 'ok' });
    expect(Object.keys(w.sale?.pages ?? {})).toEqual([B]);
    await settle();
    expect([Object.keys(w.front ?? {}), (await view(A)).state]).toEqual([['/b'], 'down']);
    expect(await ask('start', { page: A })).toEqual({ code: 'no_such_page' });
    await put(A, 'Coffee again', 'z');
    await settle();
    expect([Object.keys(w.front ?? {}).sort(), Object.keys(w.sale?.pages ?? {}).sort()]).toEqual([
      ['/a', '/b'],
      [A, B],
    ]);
  });
  test('delete: off sale at once, seven days to take it back, then really gone', async () => {
    const { w, ask, put, settle, view } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    const file = (await view(A)).file?.id;
    expect(await ask('delete', { page: B, file })).toEqual({ code: 'no_file' });
    expect(await ask('delete', { page: A, file })).toEqual({ code: 'ok' });
    expect([w.sale?.pages, await view(A)]).toMatchObject([{}, { state: 'stopped', why: 'deleted' }]);
    expect(await ask('start', { page: A })).toEqual({ code: 'no_file' });
    w.now += 6 * DAY;
    await w.bench.wake();
    expect(w.files.size).toBe(1);
    expect(await ask('undelete', { page: A, file })).toEqual({ code: 'ok' });
    expect(await ask('start', { page: A })).toEqual({ code: 'ok' });
    await ask('delete', { page: A, file });
    w.now += 7 * DAY;
    expect(await ask('undelete', { page: A, file })).toEqual({ code: 'no_file' });
    await w.bench.wake();
    expect([w.files.size, ((await ask('all')).room as { used: number }).used]).toEqual([0, 0]);
  });
  test('put back: the old text and data as a new version, sold again', async () => {
    const { w, ask, put, settle, view } = await ready();
    await put(A, 'Good', 'good');
    await settle();
    const good = (await view(A)).now;
    w.now += 2 * DAY;
    await put(A, 'False', 'false', BOB);
    await settle();
    expect(await ask('back', { page: A, version: good, base: good })).toMatchObject({ code: 'other_version', by: BOB });
    expect(await ask('back', { page: B, version: good })).toEqual({ code: 'no_such_version' });
    expect(await ask('back', { page: A, version: good, base: (await view(A)).now })).toEqual({ code: 'ok' });
    await settle();
    expect([w.front?.['/a']?.title, w.sale?.pages]).toEqual(['Good', { [A]: await sha256('good') }]);
    expect(((await ask('history', { page: A })).entries as object[])[0]).toMatchObject({ what: 'back', now: true, by: ANN });
  });
  test('put back on a page that was stopped: the page changes, the sale stays stopped', async () => {
    const { w, ask, put, settle, view } = await ready();
    await put(A, 'One', '1');
    await settle();
    await put(A, 'Two', '2');
    await settle();
    await ask('stop', { page: A });
    expect(await ask('back', { page: A, version: 1, base: 2 })).toEqual({ code: 'ok' });
    await settle();
    expect([w.front?.['/a']?.title, w.sale?.pages, (await view(A)).state]).toEqual(['One', {}, 'stopped']);
  });
  test('a draft whose file is not kept any more says so, also after it is saved again', async () => {
    const { w, ask, put, settle, upload } = await ready();
    await put(A, 'Old', 'old');
    await settle();
    const { file } = await upload(A, 'new');
    await ask('save', { page: A, draft: draft('New'), file, share: { free: 1, total: 100 }, base: 1 });
    const read = async () => (await ask('page', { page: A })).draft as Record<string, unknown>;
    expect(await read()).toMatchObject({ file: { id: file }, share: { free: 1, total: 100 } });
    expect(await read()).not.toHaveProperty('lost');
    w.now += 8 * DAY;
    await w.bench.wake();
    const lost = await read();
    expect(lost).toMatchObject({ lost: true, base: 1, draft: { title: 'New' } });
    expect(lost).not.toHaveProperty('share');
    expect(lost).not.toHaveProperty('file');
    await ask('save', { page: A, draft: draft('Newer'), base: 1, lost: true });
    expect(await read()).toMatchObject({ lost: true, draft: { title: 'Newer' } });
  });
  test('Cloudflare gave up on the alarm: looking at the page sets it again, and does not push a good one away', async () => {
    const { w, ask, put } = await ready();
    await put(A, 'Coffee', 'x');
    w.alarm = 0;
    await ask('all');
    expect(w.alarm).toBe(0); // not long ago, so it may still come
    w.now += 2 * MINUTE;
    await ask('all');
    expect(w.alarm).toBe(w.now);
  });
  test('what is kept, and for how long', async () => {
    const { w, ask, put, settle, upload } = await ready();
    await put(A, 'Long', 'long'); // stands for two days
    await settle();
    w.now += 2 * DAY;
    await put(A, 'Short', 'short'); // stands for an hour
    await upload(A, 'never published');
    await settle();
    w.now += 60 * MINUTE;
    await put(A, 'Now', 'now');
    await settle();
    const has = () => [...w.files.values()].sort();
    const later = async (days: number) => {
      w.now += days * DAY;
      await w.bench.wake();
      return has();
    };
    expect(await later(6)).toEqual(['long', 'never published', 'now', 'short']);
    expect(await later(1.1)).toEqual(['long', 'now']);
    expect(await later(82)).toEqual(['long', 'now']);
    expect(await later(2)).toEqual(['now']);
    expect(await later(400)).toEqual(['now']);
    expect(w.sale?.pages).toEqual({ [A]: await sha256('now') });
    // A year later no names are left, and the page still stands.
    expect(JSON.stringify([...w.store.data])).not.toContain(ANN);
    expect((await ask('all')).code).toBe('ok');
  });
  test('the same file twice: it goes only with the last one that needs it', async () => {
    const { w, ask, put, settle, upload } = await ready();
    await put(A, 'Coffee', 'same');
    await settle();
    const again = (await upload(B, 'same')).file;
    await ask('delete', { page: B, file: again });
    w.now += 8 * DAY;
    await w.bench.wake();
    expect([...w.files.values()]).toEqual(['same']);
  });
  test('a file that is being thrown away can’t be published in the same moment', async () => {
    const { w, ask, settle, upload } = await ready();
    const [one, two] = [(await upload(A, 'one')).file, (await upload(A, 'two')).file];
    w.now += 8 * DAY;
    const said: unknown[] = [];
    w.between = async (step) => {
      if (step !== 'deleteFile' || said.length) return;
      for (const file of [one, two]) said.push((await ask('publish', { page: A, draft: draft('Coffee'), file, check: 'compared' })).code);
    };
    await w.bench.wake();
    w.between = undefined;
    await settle();
    expect(said).toEqual(['no_file', 'no_file']);
    expect(w.files.size).toBe(0);
  });
});

describe('when something stops', () => {
  /** Never for sale: a file that is not in the storage, or the new one while the old text still stands there. The reverse lasts until the next step. */
  const sound = async (w: ReturnType<typeof world>['w'], texts: { One: string; Two: string }) => {
    const hash = w.sale?.pages[A] as string;
    expect([...w.files.keys()]).toContain(hash);
    if (hash === (await sha256(texts.Two))) expect(w.front?.['/a']?.title).toBe('Two');
  };
  test('killed at every single step, before it and after it: it always ends where it should', async () => {
    const texts = { One: 'one', Two: 'two' };
    let kills = 0;
    for (const after of [false, true])
      for (let at = 1; ; at++) {
        const x = await ready();
        await x.put(A, 'One', texts.One);
        await x.settle();
        x.w.steps.length = 0;
        x.w.now += 2 * MINUTE;
        x.w.kill = { at, after };
        const work = async () => {
          const up = await x.upload(A, texts.Two);
          await x.ask('publish', { page: A, draft: draft('Two'), file: up.file, base: 1, check: 'compared' });
          await x.settle();
        };
        const died = await work().then(() => false, (e) => { if (e instanceof Killed) return true; throw e; }); // biome-ignore format: one question
        if (!died) break;
        kills++;
        await sound(x.w, texts);
        x.start(); // the program again, with what was written down
        const { now } = await x.ask('page', { page: A });
        await sound(x.w, texts);
        x.w.now += 10_000;
        await x.w.bench.wake();
        await sound(x.w, texts);
        const title = now === 2 ? 'Two' : 'One';
        const hash = await sha256(texts[title]);
        expect([after, at, x.w.front?.['/a']?.title, x.w.sale?.pages, x.w.axp.knows]).toEqual([
          after,
          at,
          title,
          { [A]: hash },
          { [A]: hash },
        ]);
        expect((x.w.alarm - x.w.now) / DAY).toBe(1); // nothing left to do
      }
    expect(kills).toBeGreaterThanOrEqual(10);
  });
  test('killed while it takes down, deletes or takes over: the same', async () => {
    const hash = await sha256('x');
    for (const after of [false, true])
      for (let at = 1; at < 9; at++) {
        const front = { '/a': { id: A, title: 'Coffee', from: { name: 'Acme', url: 'https://acme.example/' }, text: ['x'], notes: [] } };
        const x = world({ front, list: { [A]: hash }, files: { [hash]: 'x' } });
        x.w.kill = { at, after };
        const work = async () => {
          await x.ask('take_over');
          await x.settle();
          await x.ask('down', { page: A });
          await x.settle();
          await x.ask('delete', { page: A, file: A });
          x.w.now += 8 * DAY;
          await x.race(x.w.bench.wake());
        };
        await work().catch((e) => { if (!(e instanceof Killed)) throw e; }); // biome-ignore format: one question
        x.start();
        await work();
        expect([after, at, x.w.front, x.w.sale?.pages, x.w.axp.knows, x.w.files.size, x.w.old]).toEqual([
          after,
          at,
          {},
          {},
          {},
          0,
          undefined,
        ]);
      }
  });
  test('AXP silent: every ten seconds, then each hour, and after a day the screen says so', async () => {
    const { w, ask, put, view } = await ready();
    await put(A, 'Coffee', 'x');
    w.fail = new Set(['tellAxp']);
    await w.bench.wake();
    expect([w.alarm - w.now, w.sale?.pages]).toEqual([10_000, { [A]: await sha256('x') }]);
    expect(await view(A)).toMatchObject({ state: 'going', why: 'axp' });
    w.now += 6 * MINUTE;
    await w.bench.wake();
    expect(w.alarm - w.now).toBe(60 * MINUTE);
    w.now += DAY;
    await w.bench.wake();
    expect(await view(A)).toMatchObject({ state: 'needs', why: 'axp' });
    w.fail.clear();
    await ask('again');
    await w.bench.wake();
    expect((await view(A)).state).toBe('live');
  });
  test('another page is stopped while new text waits for the storage: the old text keeps its old data, then both change', async () => {
    const { w, ask, put, settle } = await ready();
    await put(A, 'Old', 'old');
    await put(B, 'Other', 'other');
    await settle();
    const [old, fresh] = [await sha256('old'), await sha256('new')];
    await put(A, 'New', 'new');
    w.fail.add('putFront');
    await w.bench.wake();
    expect(await ask('stop', { page: B })).toEqual({ code: 'ok' });
    expect([w.front?.['/a']?.title, w.sale?.pages]).toEqual(['Old', { [A]: old }]);
    w.fail.clear();
    await settle();
    expect([w.front?.['/a']?.title, w.sale?.pages, w.axp.knows]).toEqual(['New', { [A]: fresh }, { [A]: fresh }]);
  });
  test('killed in the middle of an upload: what lies in the storage is known, and is gone after a week', async () => {
    const { w, start, upload } = await ready();
    w.steps.length = 0;
    w.kill = { at: 1, after: true };
    await expect(upload(A, 'half')).rejects.toBeInstanceOf(Killed);
    expect([...w.files.values()]).toEqual(['half']);
    start();
    w.now += 8 * DAY;
    await w.bench.wake();
    expect([...w.files.values()]).toEqual([]);
  });
  test('Cloudflare’s storage refuses: nothing new is sold, the next try is set before anything else, and no words of the fault come out', async () => {
    const { w, ask, put, upload, view } = await ready();
    await put(A, 'Coffee', 'x');
    w.fail = new Set(['putFront', 'putFile']);
    let set = 0;
    w.between = () => { set ||= w.alarm; }; // biome-ignore format: one thing
    w.alarm = 0;
    await w.bench.wake();
    expect(set).toBeGreaterThan(w.now);
    expect(w.sale?.pages).toEqual({});
    expect(await view(A)).toMatchObject({ state: 'going', why: 'storage' });
    expect(await upload(A, 'y')).toEqual({ code: 'try_again' });
    expect(((await ask('page', { page: A })).files as object[]).length).toBe(1); // the one that didn't arrive is not offered
    w.fail.add('sell');
    await w.bench.wake();
    w.fail = new Set(['sell']);
    await w.bench.wake();
    expect(await view(A)).toMatchObject({ state: 'going', why: 'site' });
    expect(JSON.stringify([w.logged, await ask('all'), await ask('history')])).not.toContain('secret');
  });
  test('AXP forgot the page, looks for it elsewhere, or doesn’t know this site', async () => {
    const { w, put, settle, view } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    w.now += 2 * MINUTE;
    w.axp.pages = [page(A, '/elsewhere')];
    expect(await view(A)).toMatchObject({ state: 'needs', why: 'other_path' });
    w.now += 2 * MINUTE;
    w.axp.pages = [];
    expect(await view(A)).toMatchObject({ state: 'needs', why: 'gone_at_axp' });
    w.now += 2 * MINUTE;
    w.fail = new Set(['pagesAtAxp']);
    w.axp.pages = [page(A, '/a')];
    expect((await view(A)).state).toBe('live'); // no answer is not a "no"
  });
  test('AXP silent: a page that nobody wrote yet stays in the list', async () => {
    const { w, view } = await ready();
    w.fail = new Set(['pagesAtAxp']);
    w.now += 2 * MINUTE;
    expect(await view(B)).toMatchObject({ state: 'draft', title: 'Page /b' });
  });
  test('another wallet or lowest price in the settings: AXP is told again', async () => {
    const { w, put, settle } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    w.axp.knows = undefined;
    w.settings = 'wallet 2';
    await w.bench.wake();
    expect(w.axp.knows).toEqual({ [A]: await sha256('x') });
  });
});

describe('taking over from the command', () => {
  const start = async () => {
    const [x, y] = [await sha256('x'), await sha256('y')];
    const p = (id: string, title: string) => ({ id, title, from: { name: 'Acme', url: 'https://acme.example/' }, text: ['Text'], notes: [] });
    return { x, y, ...world({ front: { '/a': p(A, 'Coffee'), '/b': p(B, 'Tea') }, list: { [A]: x }, files: { [x]: 'x', [y]: 'y' } }) };
  };
  test('it shows what it found and waits for a yes; then the same is on sale and the old list is gone', async () => {
    const { w, x, ask, settle, view } = await start();
    expect(await ask('all')).toEqual({ code: 'ok', found: [{ id: A, path: '/a', title: 'Coffee', locked: true, company: 'Acme' }, { id: B, path: '/b', title: 'Tea', locked: false, company: 'Acme' }] });
    expect(await ask('stop', { page: A })).toEqual({ code: 'not_taken_over' });
    expect([w.sale, w.old]).toEqual([undefined, { [A]: x }]);
    expect(await ask('take_over')).toEqual({ code: 'ok' });
    expect(await ask('take_over')).toEqual({ code: 'ok' });
    await settle();
    expect([w.sale?.pages, w.axp.knows, w.old]).toEqual([{ [A]: x }, { [A]: x }, undefined]);
    expect(w.steps).not.toContain('putFront');
    expect([await view(A), await view(B)]).toMatchObject([{ state: 'live', title: 'Coffee' }, { state: 'stopped' }]);
    expect(await ask('publish', { page: A, draft: draft('Coffee 2'), base: 1, check: 'compared' })).toEqual({ code: 'ok' });
    await settle();
    expect([Object.keys(w.front ?? {}), w.sale?.pages]).toEqual([['/a', '/b'], { [A]: x }]);
  });
}); // biome-ignore format: long lines

test('nothing found: it begins only when somebody says so, because the storage may still hide what was just put in', async () => {
  const { w, ask, view } = world();
  expect(await ask('all')).toEqual({ code: 'ok', found: [] });
  expect(await ask('company', { name: 'Acme', url: 'https://acme.example/' })).toEqual({ code: 'not_taken_over' });
  expect(w.alarm).toBe(0);
  expect(await ask('take_over')).toEqual({ code: 'ok' });
  expect((await view(A)).state).toBe('draft');
});

describe('limits', () => {
  test('a stolen login can fill neither the day nor the storage, and an old version can still be put back', async () => {
    const { w, ask, put, settle, upload, view } = await ready();
    await put(A, 'Good', 'good');
    await settle();
    w.now += 2 * DAY;
    await put(A, 'False', 'false', BOB);
    await settle();
    let last: Said = { code: 'ok' };
    for (let i = 0; last.code === 'ok' && i < 500; i++) last = await upload(A, `file ${i}`, {}, BOB);
    expect(last).toEqual({ code: 'writes_used_up' });
    const base = (await view(A)).now as number;
    expect(await ask('publish', { page: A, draft: draft('More'), base, check: 'compared' }, BOB)).toEqual({ code: 'writes_used_up' });
    // Neither can they use up the last writes by going to and fro between their own versions.
    expect(await ask('back', { page: A, version: 1, base }, ANN)).toEqual({ code: 'ok' });
    await settle();
    expect(await ask('back', { page: A, version: 2, base: 3 }, BOB)).toEqual({ code: 'writes_used_up' });
    expect(w.sale?.pages).toEqual({ [A]: await sha256('good') });
    expect((await ask('stop', { page: A })).code).toBe('ok');
  });
  test('whatever a stolen login uses up, the false text on each page and the false company name can still be taken away', async () => {
    const { w, ask, put, settle, view } = await ready();
    await put(A, 'Good A', 'a');
    await put(B, 'Good B', 'b');
    await settle();
    w.now += 2 * DAY;
    const now = async (id: string) => (await view(id)).now as number;
    const [a, b] = [await now(A), await now(B)];
    await put(B, 'False B', 'c', BOB);
    for (const name of ['Evil', 'Evil 2']) expect((await ask('company', { name, url: 'https://evil.example/' }, BOB)).code).toBe('ok');
    let last: Said = { code: 'ok' };
    for (let i = 0; last.code === 'ok' && i < 500; i++)
      last = await ask('publish', { page: A, draft: draft(`False ${i}`), base: await now(A), check: 'counted' }, BOB);
    expect(last).toEqual({ code: 'writes_used_up' });
    // Now they try to use up what is left for undoing, on the other page and on the company.
    last = { code: 'ok' };
    let times = 0;
    for (; last.code === 'ok' && times < 500; times++)
      last = times % 2 ? await ask('back', { page: B, version: b, base: await now(B) }, BOB) : await ask('down', { page: B }, BOB);
    expect(times).toBe(2 * LIMITS.undoing + 2); // putting back has an end, and with it taking down
    expect(last).toEqual({ code: 'writes_used_up' });
    expect(await ask('company', { name: 'Evil', url: 'https://evil.example/' }, BOB)).toEqual({ code: 'writes_used_up' });
    // The owner finds the old name in the history, and gets both back.
    let was: object | undefined;
    for (let before: number | undefined = 1_000; before; ) {
      const part = (await ask('history', { before })) as unknown as { entries: { what: string; was?: object }[]; more?: number };
      was = part.entries.findLast((e) => e.what === 'company' && e.was)?.was ?? was; // the oldest one
      before = part.more;
    }
    expect(was).toEqual({ name: 'Acme', url: 'https://acme.example/' });
    expect(await ask('company', was)).toEqual({ code: 'ok' });
    expect(await ask('back', { page: A, version: a, base: await now(A) })).toEqual({ code: 'ok' });
    await settle();
    expect(w.front?.['/a']).toMatchObject({ title: 'Good A', from: { name: 'Acme' } });
    expect(await ask('down', { page: A })).toEqual({ code: 'ok' });
    await settle();
    expect(JSON.stringify(w.front)).not.toMatch(/False|Evil/);
  });
  /** Somebody uses up the day's changes on page B. */
  const usedUp = async (x: Awaited<ReturnType<typeof ready>>) => {
    let last: Said = { code: 'ok' };
    for (let i = 0; last.code === 'ok' && i < 500; i++) last = await x.upload(B, `file ${i}`, {}, BOB);
    expect(last).toEqual({ code: 'writes_used_up' });
  };
  test('false text that stood for days can be put back by a thief, and still be taken down by the owner', async () => {
    const x = await ready();
    const { w, ask, put, settle, view } = x;
    const now = async () => (await view(A)).now as number;
    await put(A, 'Good', 'a');
    await settle();
    const good = await now();
    w.now += 2 * DAY;
    await put(A, 'False', 'b', BOB);
    await settle();
    const wrong = await now();
    w.now += 2 * DAY;
    expect(await ask('back', { page: A, version: good, base: wrong })).toEqual({ code: 'ok' });
    await settle();
    await usedUp(x);
    for (const version of [wrong, good, wrong])
      expect(await ask('back', { page: A, version, base: await now() }, BOB)).toEqual({ code: 'ok' });
    await settle();
    expect(w.front?.['/a']?.title).toBe('False');
    expect(await ask('back', { page: A, version: good, base: await now() })).toEqual({ code: 'writes_used_up' });
    expect(await ask('down', { page: A })).toEqual({ code: 'ok' });
    await settle();
    expect(w.front).toEqual({});
  });
  test('only the time on the website counts: not the time on a page that was down, nor before it was written there', async () => {
    const x = await ready();
    const { w, ask, put, settle, view } = x;
    const now = async () => (await view(A)).now as number;
    await put(A, 'Never seen', 'a', BOB);
    const never = await now();
    await ask('down', { page: A });
    await settle();
    w.now += 2 * DAY;
    await put(A, 'An hour', 'b', BOB);
    await settle();
    const hour = await now();
    w.now += 60 * MINUTE;
    await ask('down', { page: A });
    await settle();
    w.now += 2 * DAY;
    await put(A, 'Good', 'c');
    await settle();
    const good = await now();
    w.now += 2 * DAY;
    await put(A, 'Other', 'd');
    await settle();
    await usedUp(x);
    for (const version of [never, hour])
      expect(await ask('back', { page: A, version, base: await now() }, BOB)).toEqual({ code: 'writes_used_up' });
    expect(await ask('back', { page: A, version: good, base: await now() })).toEqual({ code: 'ok' });
  });
  test('a false company name that stood for days doesn’t push the right one out of memory', async () => {
    const x = await ready();
    const { w, ask, put, settle } = x;
    const name = (n: string, who = ANN) => ask('company', { name: n, url: 'https://acme.example/' }, who);
    await put(B, 'Tea', 'x');
    for (const [n, days] of [
      ['False', 2],
      ['Acme', 2],
      ['False 2', 0],
    ] as const) {
      w.now += days * DAY;
      expect(await name(n, BOB)).toEqual({ code: 'ok' });
      await settle();
    }
    await usedUp(x);
    expect(await name('False 3')).toEqual({ code: 'writes_used_up' });
    expect(await name('Acme')).toEqual({ code: 'ok' });
    await settle();
    expect(w.front?.['/b']?.from.name).toBe('Acme');
  });
  test('an address that is the program’s own is refused with its own word', async () => {
    const { upload, ask } = await ready({ pages: [page(A, '/robots.txt')] });
    const { file } = await upload(A, 'x');
    expect(await ask('publish', { page: A, draft: draft('X'), file, check: 'compared' })).toEqual({ code: 'path_not_usable' });
  });
  test('bytes: one file, one day, all together', async () => {
    const { w, ask, upload } = await ready();
    const big = 'x'.repeat(LIMITS.file);
    expect(await upload(A, `${big}x`)).toEqual({ code: 'file_size' });
    expect(await upload(A, '')).toEqual({ code: 'file_size' });
    for (let i = 0; i < 25; i++) expect((await upload(A, big)).code).toBe('ok');
    expect(await upload(A, 'x')).toEqual({ code: 'bytes_used_up' });
    w.now += DAY;
    expect((await upload(A, 'x')).code).toBe('ok');
    w.store.put('used', LIMITS.storage);
    expect(await upload(A, 'x')).toEqual({ code: 'storage_full' });
    expect(((await ask('all')).room as { used: number }).used).toBe(LIMITS.storage);
  });
  test('starting to sell again and again has an end; stopping has none', async () => {
    const { ask, put, settle } = await ready();
    await put(A, 'Coffee', 'x');
    await settle();
    for (let i = 0; i < LIMITS.startsADay; i++)
      expect([(await ask('stop', { page: A })).code, (await ask('start', { page: A })).code]).toEqual(['ok', 'ok']);
    expect([(await ask('stop', { page: A })).code, (await ask('start', { page: A })).code]).toEqual(['ok', 'starts_used_up']);
  });
});

test('no answer depends on what is in a locked file, and none shows it', async () => {
  // Two companies, all the same except for what is in the file. Every question there is, asked in both; the answers may not differ in one letter.
  const run = async (locked: string) => {
    const x = await ready();
    const answers: Said[] = [];
    const say = async (what: string, body: object = {}) => void answers.push(await x.ask(what, body));
    const numbers = new Map<string, string>();
    const plain = () =>
      JSON.stringify(answers).replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, (id) => {
        if (!numbers.has(id)) numbers.set(id, `#${numbers.size}`); // numbers of files are random
        return numbers.get(id) as string;
      });
    const first = await x.upload(A, locked);
    answers.push(first);
    // The thief guesses the file right in one of the two worlds, as an upload and as text.
    const guess = await x.upload(A, 'name,price\nsecret,41\n');
    answers.push(guess);
    const table = draft('Guess', { head: ['name', 'price'], rows: [['secret', '41']], text: 'secret 41' });
    await say('save', { page: A, draft: table, file: first.file });
    await say('publish', { page: A, draft: table, file: first.file, check: 'unchecked' });
    await x.settle();
    x.w.now += 2 * MINUTE;
    await say('publish', { page: A, draft: table, file: guess.file, base: 1, check: 'unchecked' });
    await x.settle();
    for (const what of ['all', 'history', 'again', 'take_over']) await say(what);
    await say('page', { page: A });
    await say('delete', { page: A, file: guess.file });
    await say('undelete', { page: A, file: guess.file });
    await say('start', { page: A });
    await say('back', { page: A, version: 1, base: 2 });
    await say('stop', { page: A });
    await say('down', { page: A });
    await say('forget', { page: A });
    await say('company', { name: 'Acme 2', url: 'https://acme.example/' });
    await say('nonsense');
    await say('all');
    x.w.now += 9 * DAY;
    await x.w.bench.wake();
    await say('all');
    expect(plain()).not.toContain('sha256');
    return plain();
  };
  const [right, wrong] = [await run('name,price\nsecret,41\n'), await run('name,price\nsecret,97\n')];
  expect(right).toBe(wrong);
  expect(wrong).not.toContain('97');
});

describe('a source: data that is fetched with a key', () => {
  const [K1, K2, K3] = ['first-key-0123456789', 'second-key-0123456789', 'third-key-0123456789'];
  const AT = 'https://api.acme.example/a.json';
  const typed = (key: string, over: object = {}) => ({ page: A, address: AT, key, has: ['price'], draft: draft('Coffee'), ...over });
  type X = Awaited<ReturnType<typeof ready>>;
  const base = async (x: X, id = A) => (await x.ask('page', { page: id })).now;
  const use = async (x: X, key: string, over: object = {}, who = ANN) => {
    const r = await x.ask('source', { ...typed(key), base: await base(x), ...over }, who);
    expect(r.code).toBe('ok');
    return (r.file as { id: string }).id;
  };
  const publish = async (x: X, file: string | undefined, title = 'Coffee', who = ANN) =>
    x.ask('publish', { page: A, draft: draft(title), file, base: await base(x), check: 'unchecked' }, who);
  const live = async (x: X, key = K1) => {
    const file = await use(x, key);
    expect(await publish(x, file)).toEqual({ code: 'ok' });
    await x.settle();
    return file;
  };
  /** Each key that still lies in the storage, wherever and in whatever form. */
  const lying = (x: X) => {
    const all = JSON.stringify([...x.w.store.data]);
    return [K1, K2, K3].filter((k) => all.includes(k));
  };
  const entry = (x: X) => x.w.sale?.pages[A] as string;

  test('typed, tried, saved, published, sold; and no answer to any question holds the key', async () => {
    const x = await ready();
    const { w, ask } = x;
    const said: unknown[] = [];
    const tried = await ask('try', { page: A, address: AT, key: K1 });
    expect(tried).toMatchObject({ code: 'ok', host: 'api.acme.example', fields: ['price'], more: 0, free: false });
    expect(w.asked).toEqual([{ address: AT, key: K1 }, { address: AT, key: undefined }]);
    expect(lying(x)).toEqual([]); // trying keeps nothing
    const file = await use(x, K1);
    said.push(tried, await ask('page', { page: A }), await publish(x, file));
    await x.settle();
    expect(w.live).toEqual([A]);
    expect(entry(x)).toBe(await sha256(file));
    expect(new TextDecoder().decode((await w.bench.fresh(A, entry(x)))?.body)).toBe('{"price":1}');
    expect(w.asked.at(-1)).toEqual({ address: AT, key: K1 });
    w.site = () => ({ why: 'status', status: 500 });
    for (const what of ['all', 'history', 'again']) said.push(await ask(what));
    for (const what of ['page', 'history', 'retry', 'stop', 'start', 'down', 'forget']) said.push(await ask(what, { page: A }));
    said.push(await ask('source', typed(K1)), await ask('try', { page: A, address: AT, key: K1 }), await ask('try', { page: A, address: `${AT}?k=${K1}`, key: K1 }), await ask('back', { page: A, version: 1 }));
    said.push(await ask('remove', { page: A }), await ask('history'), await ask('all'), w.logged);
    expect(JSON.stringify(said)).toContain(AT);
    expect(JSON.stringify(said)).not.toContain(K1);
  });
  test('address, fields and key change only together: no question takes one without the others', async () => {
    const x = await ready();
    const file = await live(x);
    const { key: _, ...noKey } = typed(K1);
    const { address: __, ...noAddress } = typed(K1);
    const { has: ___, ...noFields } = typed(K1);
    for (const o of [noKey, noAddress, noFields, { ...typed(K1), has: [] }, { ...typed(K1), file }]) expect(await x.ask('source', o)).toEqual({ code: 'not_readable' });
    const at = x.w.asked.length;
    for (const o of [{ page: A, address: 'https://thief.example/' }, { page: A, live: { address: 'https://thief.example/' } }]) expect(await x.ask('retry', o)).toEqual({ code: 'not_readable' });
    expect(await x.ask('retry', { page: A })).toEqual({ code: 'ok' });
    expect(x.w.asked.slice(at)).toEqual([{ address: AT, key: K1 }]);
  });
  test('without a setting that keeps it to what is public, no key is taken, sent or used', async () => {
    const x = await ready();
    await live(x);
    x.w.own = null;
    const at = x.w.asked.length;
    expect(await x.ask('try', { page: A, address: AT, key: K2 })).toEqual({ code: 'no_live_here' });
    expect(await x.ask('source', typed(K2))).toEqual({ code: 'no_live_here' });
    expect(await x.ask('retry', { page: A })).toEqual({ code: 'no_live_here' });
    expect(await x.w.bench.fresh(A, entry(x))).toBeNull();
    expect(x.w.asked.length).toBe(at);
    expect(await x.ask('remove', { page: A })).toEqual({ code: 'ok' }); // taking away always works
    expect(lying(x)).toEqual([]);
  });

  test('replaced: the old source sells until the new one does, then its key is gone', async () => {
    const x = await ready();
    await live(x);
    const old = entry(x);
    const next = await use(x, K2);
    expect(lying(x)).toEqual([K1, K2]);
    x.w.fail.add('sell');
    await publish(x, next);
    await x.settle(2);
    expect(await x.w.bench.fresh(A, old)).not.toBeNull();
    x.w.fail.clear();
    await x.settle();
    expect(lying(x)).toEqual([K2]);
    expect([await x.w.bench.fresh(A, old), entry(x) === old]).toEqual([null, false]);
    expect(await x.w.bench.fresh(A, entry(x))).not.toBeNull();
    expect(await x.w.bench.fresh(B, entry(x))).toBeNull(); // only on its own page
  });
  test('two replacements in a row, a file in its place, a draft thrown away or saved with something else: nothing is left', async () => {
    const x = await ready();
    await live(x);
    await publish(x, await use(x, K2));
    await publish(x, await use(x, K3));
    await x.settle();
    expect(lying(x)).toEqual([K3]);
    await x.put(A, 'Coffee', 'a,b\n1,2\n');
    await x.settle();
    expect([lying(x), x.w.live]).toEqual([[], []]);
    await use(x, K1);
    await x.ask('forget', { page: A });
    expect(lying(x)).toEqual([]);
    await use(x, K1);
    await x.ask('save', { page: A, draft: draft('Coffee') });
    expect(lying(x)).toEqual([]);
  });
  test('a draft holds its key for seven days and not longer, also when nobody comes', async () => {
    const x = await ready();
    const file = await use(x, K1);
    const end = x.w.now + 7 * DAY;
    x.w.now = x.w.alarm + 300 * MINUTE; // so that no daily look falls on the end by itself
    await x.w.bench.wake();
    for (let i = 0; i < 20 && x.w.alarm < end - 1_000; i++) {
      x.w.now = x.w.alarm;
      await x.w.bench.wake();
    }
    expect(lying(x)).toEqual([K1]);
    x.w.now = x.w.alarm;
    expect(x.w.now - end).toBeLessThan(MINUTE);
    await x.w.bench.wake();
    expect(lying(x)).toEqual([]);
    expect((await x.ask('page', { page: A })).draft).toMatchObject({ lost: true });
    expect((await publish(x, file)).code).toMatch(/^no_(key|file)$/);
  });
  test('a draft that is over loses its key with the next thing anybody does, even if no alarm came', async () => {
    const x = await ready();
    await use(x, K1);
    x.w.now += 7 * DAY;
    await x.ask('forget', { page: B }, BOB);
    expect(lying(x)).toEqual([]);
  });
  test('removed: off sale at once and every key of the page gone, also from the drafts of others, and with all limits used up', async () => {
    const x = await ready();
    await live(x);
    await use(x, K2, {}, BOB);
    await use(x, K3, { page: B, base: undefined });
    x.w.store.put('today', { ...(x.w.store.get('today') as object), writes: 200, starts: 50, tries: { [ANN]: 20 } });
    expect(await x.ask('remove', { page: A })).toEqual({ code: 'ok' });
    expect([x.w.sale?.pages, lying(x)]).toEqual([{}, [K3]]);
    expect(await x.view(A)).toMatchObject({ state: 'stopped', why: 'removed' });
    expect(await x.ask('start', { page: A })).toEqual({ code: 'no_file' });
    const { file } = await x.view(A);
    expect(await x.ask('undelete', { page: A, file: file?.id })).toEqual({ code: 'no_file' });
    expect((await x.ask('page', { page: A }, BOB)).draft).toMatchObject({ lost: true });
    expect(x.w.front?.['/a']).toBeTruthy(); // the free page stands
  });
  test('removed while the site is being asked: it does not come back', async () => {
    const x = await ready();
    await live(x);
    x.w.between = async (step) => { if (step === 'look') { x.w.between = undefined; await x.ask('remove', { page: A }); } }; // biome-ignore format: one thing
    await x.w.bench.fresh(A, entry(x));
    expect([lying(x), x.w.sale?.pages, [...x.w.store.data.keys()].filter((k) => k.startsWith('health/'))]).toEqual([[], {}, []]);
  });
  test('removed while "Use this" waits for the site: the new key is not kept either, and the person is told', async () => {
    const x = await ready();
    await live(x);
    const between = async () => expect(await x.ask('remove', { page: A }, BOB)).toEqual({ code: 'ok' });
    x.w.between = async (step) => { if (step === 'look') { x.w.between = undefined; await between(); } }; // biome-ignore format: one thing
    expect(await x.ask('source', typed(K2))).toEqual({ code: 'removed_meanwhile' });
    expect([lying(x), (await x.ask('page', { page: A })).draft]).toEqual([[], undefined]);
    expect(await x.ask('source', typed(K3))).toMatchObject({ code: 'ok' }); // typed again after it, it counts
    expect(lying(x)).toEqual([K3]);
  });
  test('the page went away at AXP while "Use this" waits for the site: no key is kept', async () => {
    const x = await ready();
    x.w.between = async (step) => {
      if (step !== 'look') return;
      x.w.between = undefined;
      x.w.axp.pages = x.w.axp.pages.filter((p) => p.id !== A);
      x.w.now += 20 * MINUTE;
      await x.ask('all');
    };
    expect(await x.ask('source', typed(K1))).toEqual({ code: 'no_such_page' });
    expect(lying(x)).toEqual([]);
  });
  test('saving a draft again and again does not keep an old key: seven days after it was typed it is over', async () => {
    const x = await ready();
    const old = await use(x, K1, {}, BOB);
    await publish(x, await use(x, K2));
    await x.settle();
    for (let day = 1; day <= 8; day++) {
      x.w.now += DAY;
      await x.ask('save', { page: A, draft: draft('Coffee'), file: old }, BOB);
      await x.w.bench.wake();
      expect(lying(x)).toEqual(day < 7 ? [K1, K2] : [K2]);
    }
    expect((await x.ask('page', { page: A }, BOB)).draft).toMatchObject({ lost: true });
    expect((await publish(x, old)).code).toMatch(/^no_(key|file)$/);
  });
  test('"put this back" brings the text, and never takes a good source away or an old one back', async () => {
    const x = await ready();
    await x.put(A, 'Upload', 'a,b\n1,2\n');
    await x.settle();
    const first = (await x.view(A)).now;
    await live(x, K1);
    const second = (await x.view(A)).now;
    await publish(x, await use(x, K2), 'Tea');
    await x.settle();
    const good = entry(x);
    for (const version of [first, second]) {
      expect(await x.ask('back', { page: A, version, base: await base(x) })).toEqual({ code: 'ok' });
      await x.settle();
      expect([entry(x), lying(x)]).toEqual([good, [K2]]);
    }
    expect((await x.view(A)).title).toBe('Coffee');
    // With a file on sale today, an old source brings only its text either.
    await x.put(A, 'Upload 2', 'c,d\n3,4\n');
    await x.settle();
    const upload = entry(x);
    expect(await x.ask('back', { page: A, version: second, base: await base(x) })).toEqual({ code: 'ok' });
    await x.settle();
    expect([entry(x), lying(x), x.w.live]).toEqual([upload, [], []]);
  });

  test('stopped after any single step: no key is left that should not be, and none is missing', async () => {
    let steps = 0;
    for (let at = 1; !steps; at++)
      for (const after of [false, true]) {
        const x = await ready();
        await live(x);
        const next = await use(x, K2);
        x.w.steps.length = 0;
        x.w.kill = { at, after };
        try {
          await publish(x, next);
          await x.settle();
          await x.ask('remove', { page: A });
          await x.settle();
          if (!after) continue;
          steps = at - 1; // nothing was left to stop at
        } catch (error) {
          if (!(error instanceof Killed)) throw error;
        }
        x.start();
        await x.settle();
        const now = (await x.view(A)).file as unknown as { live?: { key: boolean }; gone?: number };
        const keys = lying(x);
        expect([at, after, keys.length <= 1, !!now?.live?.key === (keys.length === 1), !!entry(x) === (keys.length === 1)]).toEqual([at, after, true, true, true]);
      }
    expect(steps).toBeGreaterThan(4);
  });

  test('a broken source: a rest after three failures, "needs you" with the reason, and both outlive a sleep', async () => {
    const x = await ready();
    await live(x);
    x.w.now += 5 * MINUTE;
    x.w.site = () => ({ why: 'refused', status: 401 });
    const at = x.w.asked.length;
    for (let i = 0; i < 5; i++) {
      expect(await x.w.bench.fresh(A, entry(x))).toBeNull();
      x.start(); // the object slept in between
    }
    expect(x.w.asked.length).toBe(at + 3);
    expect(await x.view(A)).toMatchObject({ state: 'needs', why: 'source', file: { live: { times: 3, bad: { why: 'refused' } } } });
    x.w.now += 10_000;
    x.w.site = () => ({ body: bytes('{"price":2}'), type: 'application/json', fields: ['price'] });
    expect(await x.w.bench.fresh(A, entry(x))).not.toBeNull();
    expect(await x.view(A)).toMatchObject({ state: 'live' });
  });
  test('twenty tries a day for each person, all kinds together, and nobody uses up those of another', async () => {
    const x = await ready();
    const file = await live(x); // one
    for (let i = 0; i < 18; i++) expect((await x.ask('try', { page: A, address: AT, key: K1 })).code).toBe('ok');
    expect((await x.ask('retry', { page: A })).code).toBe('ok');
    const at = x.w.asked.length;
    for (const [what, o] of [['try', { page: A, address: AT, key: K1 }], ['source', typed(K1)], ['retry', { page: A }]] as const) expect(await x.ask(what, o)).toEqual({ code: 'tries_used_up' });
    expect(x.w.asked.length).toBe(at);
    expect((await x.ask('retry', { page: A }, BOB)).code).toBe('ok');
    x.w.now += DAY;
    expect((await x.ask('retry', { page: A })).code).toBe('ok');
    expect(file).toBeTruthy();
  });
  test('names of fields: fifty at most, none too long, and a source that anybody can read is named', async () => {
    const x = await ready();
    const fields = [...Array.from({ length: 60 }, (_, i) => `f${i}`), 'x'.repeat(61)];
    x.w.site = () => ({ body: bytes('{}'), type: 'application/json', fields });
    const r = (await x.ask('try', { page: A, address: AT, key: K1 })) as unknown as { fields: string[]; more: number; free: boolean };
    expect([r.fields, r.more, r.free]).toEqual([fields.slice(0, 50), 11, true]);
    x.w.site = () => ({ body: bytes('{}'), type: 'application/json', fields: [] });
    expect(await x.ask('try', { page: A, address: AT, key: K1 })).toEqual({ code: 'source', why: 'no_fields' });
    expect((await x.ask('try', { page: '33333333-3333-4333-8333-333333333333', address: AT, key: K1 })).code).toBe('no_such_page');
  });
}); // biome-ignore format: long lines

test('from the Install button: the company is known, so it has begun already, and a later change on the page stays', async () => {
  const { w, ask, view } = world();
  w.company = { name: 'Acme', url: 'https://acme.example/' };
  expect(await ask('all')).toMatchObject({ code: 'ok', company: { name: 'Acme', url: 'https://acme.example/' } });
  expect((await view(A)).state).toBe('draft');
  expect(await ask('company', { name: 'Acme Coffee', url: 'https://acme.example/' })).toEqual({ code: 'ok' });
  expect(await ask('all')).toMatchObject({ company: { name: 'Acme Coffee' } });
  // Something that is no website: then it asks, as everywhere else.
  const other = world();
  other.w.company = { name: 'Acme', url: 'not a page' };
  expect(await other.ask('all')).toEqual({ code: 'ok', found: [] });
});
