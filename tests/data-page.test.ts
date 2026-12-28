// The door of the data page, in Cloudflare's own runtime with its imitation of the login. One test for each lock.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type FrontPage, NETWORK, NO_DRAFT, oneKey, sha256, sign, TEST_USDC, verify } from '@axp/core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createTestHarness } from 'wrangler';
import { screen } from '../packages/paywall/screen/build.ts';
import { address } from './fixtures.ts';
import { makeKeys } from './keys.ts';

// The imitation speaks http only, and our program takes that from this computer alone. How it treats real addresses is a test of its own below.
const HOST = 'localhost:4321';
const OWN = 'data.company.example';
const PAGE = `http://${HOST}`;
const AUD = 'a1b2c3';
const ANN = 'ann@company.example';
const SECRET = 'name,price\nChair,77123\n';
/** By hand, because that file's own types are Cloudflare's, and this one runs in Node. */
const door = (await import(['../packages/paywall/src', 'data-page.ts'].join('/'))) as {
  dataPage(request: Request, env: object, ctx: object): Promise<Response>;
  isDataPage(url: URL, env: object): boolean;
};
const keys = await makeKeys();
const siteId = randomUUID();
const [A, B] = [randomUUID(), randomUUID()];
const folder = join(import.meta.dirname, '../packages/paywall');
const temp = mkdtempSync(join(tmpdir(), 'axp-page-'));
type Harness = ReturnType<typeof createTestHarness>;
type Kv = {
  get(k: string): Promise<string | null>;
  put(k: string, v: string, o?: object): Promise<void>;
  list(): Promise<{ keys: { name: string }[] }>;
};
const open: Harness[] = [];

/** AXP and the payment service. What the site says is kept, checked with its own key. */
const told: { path: string; body: string }[] = [];
const outside = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    told.push({ path: req.url ?? '', body });
    const said = req.url === '/v1/pages' ? { code: 'ok', pages: [{ id: A, path: '/prices', title: 'Prices', price: '10000' }, { id: B, path: '/other', title: 'Other', price: '10' }] }
      : req.url === '/v1/data' ? { code: 'ok', unknown: [] }
      : { kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK, extra: { feePayer: address(), features: { smartWalletSupported: true } } }] };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(said));
  });
}); // biome-ignore format: a small world

let at: string;
/** The program with these settings, and with this person signed in. */
async function program(o: { flags?: string[]; vars?: Record<string, string>; people?: string | null; login?: { aud: string; identity: Record<string, unknown> } | null } = {}) {
  const settings = JSON.parse(readFileSync(join(folder, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')) as { main: string; vars: object; compatibility_flags: string[] };
  const login = o.login === undefined ? { aud: AUD, identity: { email: ANN } } : o.login;
  const configPath = join(temp, `${randomUUID()}.json`);
  const vars = {
    ...settings.vars, AXP_ROOT_KEY: keys.root.x, SITE_ID: siteId, PAY_TO: address(), LOWEST_PRICE: '1', FACILITATOR_URL: at, AXP_URL: at, ORIGIN: '', OWN_ADDRESS: OWN,
    DATA_PAGE_ADDRESS: HOST, DATA_PAGE_LOGIN: AUD, ...o.vars,
  };
  writeFileSync(configPath, JSON.stringify({ ...settings, $schema: undefined, main: join(folder, settings.main), vars, compatibility_flags: [...settings.compatibility_flags, ...(o.flags ?? [])], ...(login ? { access: { dev: login } } : {}) }));
  const people = o.people === undefined ? `Maya@company.example, ${ANN}` : o.people;
  const h = createTestHarness({ workers: [{ configPath, ...(people === null ? {} : { secrets: { DATA_PAGE_PEOPLE: people } }) }] });
  await h.listen();
  open.push(h);
  const call = async (url: string, init: RequestInit = {}) => {
    const r = await h.fetch(url, { redirect: 'manual', ...init } as never);
    return { status: r.status, text: await r.text(), headers: r.headers };
  };
  const ask = async (what: string, body: object = {}, headers: Record<string, string> = {}, origin = PAGE) =>
    call(`${PAGE}/api/${what}`, { method: 'POST', body: JSON.stringify(body), headers: { origin, 'x-axp-desk': '1', ...headers } });
  const upload = (page: string, text: string, headers: Record<string, string> = {}) =>
    call(`${PAGE}/api/upload`, { method: 'POST', body: text, headers: { origin: PAGE, 'x-axp-desk': '1', 'x-axp-file': encodeURIComponent(JSON.stringify({ page, name: 'März.csv', rows: 1, type: 'text/csv' })), ...headers } });
  const kv = async () => (await h.getWorker<{ DATA: Kv }>('axp-paywall').getEnv()).DATA;
  return { h, call, ask, upload, kv };
} // biome-ignore format: long lines
let good: Awaited<ReturnType<typeof program>>;
beforeAll(async () => {
  await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
  at = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
  good = await program();
}, 60_000);
afterAll(async () => {
  await Promise.all(open.map((h) => h.close()));
  outside.close();
  rmSync(temp, { recursive: true });
});
const NOTHING = { status: 404, text: '{"code":"unknown"}' };

describe('who gets in', () => {
  test('the person on the list, through our own login: the page and its answers', async () => {
    const r = await good.call(`${PAGE}/`);
    expect([r.status, r.headers.get('content-type')]).toEqual([200, 'text/html; charset=utf-8']);
    const rules = r.headers.get('content-security-policy') as string;
    for (const rule of ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "form-action 'none'", "base-uri 'none'", "connect-src 'self'"]) expect(rules).toContain(rule);
    expect(rules).not.toMatch(/unsafe|https?:|\*/);
    expect([r.headers.get('cache-control'), r.headers.get('x-frame-options'), r.headers.get('cross-origin-opener-policy')]).toEqual(['private, no-store', 'DENY', 'same-origin']);
    const said = JSON.parse((await good.ask('settings')).text);
    expect(said).toMatchObject({ code: 'ok', who: ANN, people: ['maya@company.example', ANN], address: OWN, siteId });
  });
  test('another address of the same program: nothing', async () => {
    for (const host of ['localhost:4322', '7f3a-axp-data.company.workers.dev', OWN]) {
      const r = await good.call(`http://${host}/api/settings`, { method: 'POST', body: '{}', headers: { origin: `http://${host}`, 'x-axp-desk': '1' } });
      expect([host, r.status === 404 || r.status === 405, r.text.includes(ANN)]).toEqual([host, true, false]);
    }
  });
  test('on the real internet: the exact address, and only with encryption', async () => {
    const real = 'axp-data.company.workers.dev';
    const env = { OWN_ADDRESS: OWN, DATA_PAGE_ADDRESS: real, DATA_PAGE_LOGIN: AUD, DATA_PAGE_PEOPLE: ANN };
    const ctx = { access: { aud: AUD, getIdentity: async () => ({ email: ANN }) } };
    const status = async (url: string, over = {}) => (await door.dataPage(new Request(url), { ...env, ...over }, ctx)).status;
    expect(await status(`https://${real}/`)).toBe(200);
    expect(await status(`http://${real}/`)).toBe(404);
    expect(await status(`https://${real}/`, { OWN_ADDRESS: real })).toBe(404);
    for (const host of [`7f3a-${real}`, `${real}:8443`, `${real}.`, 'axp-data.other.workers.dev', OWN]) expect([host, door.isDataPage(new URL(`https://${host}/`), env)]).toEqual([host, false]);
    expect(door.isDataPage(new URL(`https://${real}/`), { DATA_PAGE_ADDRESS: '' })).toBe(false);
  });
  test.each([
    ['nobody signed in', { login: null }],
    ['signed in for another application', { login: { aud: 'other', identity: { email: ANN } } }],
    ['the setting for our application is empty', { vars: { DATA_PAGE_LOGIN: '' }, login: { aud: '', identity: { email: ANN } } }],
    ['a machine or a device without an email', { login: { aud: AUD, identity: {} } }],
    ['let in by Access, but not on our list', { login: { aud: AUD, identity: { email: 'eve@company.example' } } }],
    ['nearly on our list', { login: { aud: AUD, identity: { email: 'nn@company.example' } } }],
    ['a letter that turns into another one', { login: { aud: AUD, identity: { email: 'mar\u212a@company.example' } }, people: 'mark@company.example' }],
    ['the list is empty', { people: '' }],
    ['there is no list', { people: null }],
    ['no address of its own', { vars: { OWN_ADDRESS: '' } }],
  ] as [string, Parameters<typeof program>[0]][])('not: %s', async (_, o) => {
    const x = await program(o);
    expect(await x.call(`${PAGE}/`)).toMatchObject(NOTHING);
    expect(await x.ask('settings')).toMatchObject(NOTHING);
    expect(await x.ask('all')).toMatchObject(NOTHING);
    expect(await x.upload(A, SECRET)).toMatchObject(NOTHING);
    expect((await (await x.kv()).list()).keys).toEqual([]);
  });
  test('written differently is still the same person', async () => {
    const x = await program({ login: { aud: AUD, identity: { email: ' Ann@Company.Example ' } }, people: `x@y.example\n${ANN.toUpperCase()}` });
    expect(JSON.parse((await x.ask('settings')).text).who).toBe(ANN);
  });
  test('every question needs to come from this page itself, also one that only reads', async () => {
    const sibling = 'http://localhost:4322';
    for (const what of ['settings', 'all', 'stop']) {
      expect(await good.ask(what, {}, {}, sibling)).toMatchObject(NOTHING);
      expect(await good.ask(what, {}, {}, 'null')).toMatchObject(NOTHING);
      expect(await good.call(`${PAGE}/api/${what}`, { method: 'POST', body: '{}', headers: { 'x-axp-desk': '1' } })).toMatchObject(NOTHING);
      expect(await good.call(`${PAGE}/api/${what}`, { method: 'POST', body: '{}', headers: { origin: PAGE } })).toMatchObject(NOTHING);
      expect(await good.call(`${PAGE}/api/${what}`, { headers: { 'x-axp-desk': '1' } })).toMatchObject(NOTHING);
    }
    expect(await good.upload(A, SECRET, { origin: sibling })).toMatchObject(NOTHING);
  });
  test('the public address knows nothing of it, and "tell AXP" of the command is shut', async () => {
    const key = JSON.parse((await good.call(`http://${OWN}/.axp/key`)).text);
    expect(key).toMatchObject({ siteId, dataPage: true });
    expect((await good.call(`http://${OWN}/.axp/data/x`, { method: 'POST' })).status).toBe(404);
    expect(JSON.parse((await (await program({ vars: { DATA_PAGE_LOGIN: '' } })).call(`http://${OWN}/.axp/key`)).text)).toMatchObject({ dataPage: false });
  });
}); // biome-ignore format: long lines

test('from the first visit to a sale: written here, seen by visitors, priced for a payment, stopped at once', async () => {
  const x = await program();
  const say = async (what: string, body: object = {}) => JSON.parse((await x.ask(what, body)).text) as Record<string, unknown> & { code: string };
  expect(await say('all')).toEqual({ code: 'ok', found: [] });
  expect(await say('take_over')).toEqual({ code: 'ok' });
  expect((await say('all')).pages).toMatchObject([{ id: A, path: '/prices', title: 'Prices', state: 'draft', price: '10000' }, { id: B }]);
  expect(await say('company', { name: 'Company', url: 'https://www.company.example/' })).toEqual({ code: 'ok' });
  const file = JSON.parse((await x.upload(A, SECRET)).text).file as string;
  const draft = { ...NO_DRAFT, title: 'Prices of chairs', text: 'We measure prices.\n\n<script>alert(1)</script>' };
  expect(await say('publish', { page: A, draft, file, check: 'compared' })).toEqual({ code: 'ok' });
  const until = async (state: string) => {
    for (let i = 0; i < 60; i++) {
      const p = ((await say('all')).pages as { state: string }[])[0];
      if (p?.state === state) return p;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`never ${state}`);
  };
  await until('going');
  const hash = await sha256(SECRET);
  const { receiptKey } = JSON.parse((await x.call(`http://${OWN}/.axp/key`)).text) as { receiptKey: string };
  const last = async () => {
    for (let i = 0; i < 60; i++) {
      const jws = told.filter((t) => t.path === '/v1/data').at(-1)?.body;
      const said = jws && (await verify('data', jws, oneKey('receipts', 'data', receiptKey), { siteId }).catch(() => undefined));
      if (said) return said.pages;
      await new Promise((r) => setTimeout(r, 250));
    }
    return undefined;
  };
  for (let i = 0; i < 40 && !(await last())?.[A]; i++) await new Promise((r) => setTimeout(r, 250));
  expect(await last()).toEqual({ [A]: hash });
  const front = JSON.parse((await (await x.kv()).get('front')) as string) as Record<string, FrontPage>;
  expect(front['/prices']).toMatchObject({ title: 'Prices of chairs', from: { name: 'Company' } });
  const seen = await x.call(`http://${OWN}/prices`);
  expect(seen.text).toContain('&lt;script&gt;');
  expect(seen.text).not.toContain('77123');

  // An open that a sponsor would pay for: priced while it is for sale, and not one moment longer.
  const now = Math.floor(Date.now() / 1000);
  const config = await sign('config', { v: 1, siteId, version: 1, expiresAt: now + 3600, resources: [{ resourceId: A, publicPath: '/prices', title: 'All', contentHash: hash, priceAtomic: '10000', sponsored: true }] }, keys.site);
  const offers = await sign('offers', { v: 1, siteId, version: 1, issuedAt: now, items: [{ offerId: 'abcdef123456', resourceId: A, priceAtomic: '10000', asset: TEST_USDC, network: NETWORK, advertiserName: 'Acme', line: 'A fact.', linkKey: 'a'.repeat(43), showUntil: now + 600, honourUntil: now + 900, templateVersion: 2 }] }, keys.site);
  expect((await x.call(`http://${OWN}/.axp/update`, { method: 'POST', body: JSON.stringify({ keys: keys.jws, config, offers }), headers: { 'content-type': 'application/json' } })).status).toBe(200);
  const price = async () => {
    const [openId, iat] = [randomUUID(), Math.floor(Date.now() / 1000)];
    const ask = await sign('ask', { v: 1, act: 'quote', siteId, openId, resourceId: A, offerId: 'abcdef123456', iat, exp: iat + 60 }, keys.gateway);
    const r = await x.call(`http://${OWN}/.axp/paid/${A}/abcdef123456/${openId}`, { headers: { 'x-axp-ask': ask } });
    return [r.status, JSON.parse(r.text).state];
  };
  expect(await price()).toEqual([402, 'quoted']);
  expect(await say('stop', { page: A })).toEqual({ code: 'ok' });
  expect(await price()).toEqual([410, 'no_data']);
  // Neither the command's old list nor an older one of our own brings it back.
  const old = JSON.stringify({ word: 'x', pages: { [A]: hash } });
  await (await x.kv()).put('pages', old);
  expect((await x.call(`http://${OWN}/.axp/data/${await sha256(old)}`, { method: 'POST' })).status).toBe(404); // nor is AXP told of it
  const { SITE } = await x.h.getWorker<{ SITE: { get(id: unknown): { sell(rev: number, pages: object): Promise<void> }; idFromName(n: string): unknown } }>('axp-paywall').getEnv();
  await SITE.get(SITE.idFromName('one')).sell(1, { [A]: hash });
  expect(await price()).toEqual([410, 'no_data']);
  expect(((await say('all')).pages as object[])[0]).toMatchObject({ state: 'stopped' });
  // Nothing that the page may ask for gives the file back.
  for (const what of ['all', 'page', 'history', 'settings']) expect((await x.ask(what, what === 'page' ? { page: A } : {})).text).not.toMatch(/77123|sha256/);
  for (const path of ['/api/file', `/api/${file}`, `/${file}`, `/${hash}`, '/front', '/.axp/key']) expect(await x.call(`${PAGE}${path}`)).toMatchObject(NOTHING);
}, 60_000); // biome-ignore format: long lines

test('too large, without a length, or not readable: refused before anything is written', async () => {
  const x = await program();
  await x.ask('take_over');
  expect(JSON.parse((await x.upload(A, 'x'.repeat(2_000_001))).text)).toEqual({ code: 'file_size' });
  expect(JSON.parse((await x.ask('company', { name: 'x'.repeat(1_100_000) })).text)).toEqual({ code: 'too_large' });
  expect(await x.upload(A, SECRET, { 'x-axp-file': '%' })).toMatchObject(NOTHING);
  expect(JSON.parse((await x.upload(A, SECRET, { 'x-axp-file': '{}' })).text)).toEqual({ code: 'not_readable' });
  expect((await (await x.kv()).list()).keys).toEqual([]);
});

test('the settings never contain static files, preview addresses or another object than these', () => {
  const text = readFileSync(join(folder, 'wrangler.jsonc'), 'utf8');
  expect(text).not.toMatch(/"assets"|"site"/); // with those our program doesn't learn who is signed in
  expect(text).toContain('"new_sqlite_classes": ["Site", "Paid", "Desk", "Book"]');
});
test('the page’s program is made from the files that we read, and has no way to turn text into HTML', async () => {
  expect(readFileSync(join(folder, 'src/screen.gen.ts'), 'utf8')).toBe(await screen());
  const { SCREEN_JS } = await import('../packages/paywall/src/screen.gen.ts');
  expect(SCREEN_JS).not.toMatch(
    /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|https?:\/\/(?!example\.com)[a-z]/,
  );
});

test('a key for live data is taken only with the setting that keeps the program to what is public', async () => {
  const KEY = 'a-key-of-the-publisher-0123';
  const asked: (string | undefined)[] = [];
  const theirs = createServer((q, r) => {
    asked.push(q.headers.authorization);
    r.writeHead(q.headers.authorization ? 200 : 401, { 'content-type': 'application/json' }).end('{"price":77123}');
  });
  await new Promise<void>((r) => theirs.listen(0, '127.0.0.1', r));
  const o = { page: A, address: `http://127.0.0.1:${(theirs.address() as AddressInfo).port}/x`, key: KEY };
  const tried = async (x: Awaited<ReturnType<typeof program>>) => {
    await x.ask('take_over');
    await x.ask('all');
    return x.ask('try', o);
  };
  expect(JSON.parse((await tried(await program())).text)).toEqual({ code: 'no_live_here' });
  expect(asked).toEqual([]);
  const x = await program({ flags: ['global_fetch_strictly_public'] });
  const said = await tried(x);
  expect(JSON.parse(said.text)).toMatchObject({ code: 'ok', fields: ['price'], free: false });
  expect(asked).toEqual([`Bearer ${KEY}`, undefined]);
  expect(said.text).not.toMatch(/77123|a-key-of/);
  expect(JSON.parse((await x.ask('try', { ...o, address: `https://${OWN}/x` })).text)).toEqual({ code: 'source', why: 'own_address' });
  expect(JSON.stringify(x.h.getLogs())).not.toContain('a-key-of');
  theirs.close();
}, 60_000);
