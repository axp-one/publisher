// The two Workers of a program that AXP installed, in Cloudflare's own runtime: the takeover, the first device, a page that goes live, and what a
// stranger meets at each address. The door's rules one by one are in takeover-and-sign-in.test.ts.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NETWORK, NO_DRAFT, VERSION } from '@axp/core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTestHarness } from 'wrangler';
import { Passkey, TestWallet } from '../authenticator.ts';
import { address } from '../fixtures.ts';
import { makeKeys } from '../keys.ts';

const HOST = 'localhost:4321';
const PAGE = `http://${HOST}`;
const OWN = 'data.company.example';
const A = randomUUID();
const KEY = 'key-of-the-install';
const wallet = new TestWallet();
const keys = await makeKeys();
const folder = join(import.meta.dirname, '../../packages/paywall');
const temp = mkdtempSync(join(tmpdir(), 'axp-door-'));

/** AXP, the payment service and Cloudflare. */
let cloudflare = 200;
const seen: { url: string; key: string | undefined }[] = [];
const outside = createServer((req, res) => {
  req.resume().on('end', () => {
    if (req.url?.startsWith('/accounts/')) {
      seen.push({ url: req.url, key: req.headers.authorization });
      return res.writeHead(cloudflare, { 'content-type': 'application/json' }).end('{}');
    }
    const said = req.url === '/v1/pages' ? { code: 'ok', pages: [{ id: A, path: '/prices', title: 'Prices', price: '10000' }] }
      : req.url === '/v1/data' ? { code: 'ok', unknown: [] }
      : { kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK, extra: { feePayer: address(), features: { smartWalletSupported: true } } }] };
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(said));
  });
}); // biome-ignore format: a small world

type Harness = ReturnType<typeof createTestHarness>;
let h: Harness;
const config = (file: string, vars: Record<string, string>) => {
  const settings = JSON.parse(readFileSync(join(folder, file), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')) as { main: string; vars: object };
  const configPath = join(temp, `${randomUUID()}.json`);
  writeFileSync(configPath, JSON.stringify({ ...settings, $schema: undefined, main: join(folder, settings.main), vars: { ...settings.vars, ...vars } }));
  return { configPath };
}; // biome-ignore format: one file
let at = '';
const both = (readers: Record<string, string> = {}, data: Record<string, string> = {}) => [
  { ...config('wrangler.data.jsonc', { DATA_PAGE_ADDRESS: HOST, PERSON: 'Maya', INSTALL_ENDS: [60, 65].map((m) => new Date(Date.now() + m * 60_000).toISOString()).join(' '), CLOUDFLARE_API: at, ...data }), secrets: { INSTALL_KEY: KEY, INSTALL_ACCOUNT: 'acc' } },
  config('wrangler.jsonc', { AXP_ROOT_KEY: keys.root.x, SITE_ID: randomUUID(), PAY_TO: wallet.address, LOWEST_PRICE: '1', FACILITATOR_URL: at, AXP_URL: at, ORIGIN: '', OWN_ADDRESS: OWN, DATA_PAGE_ADDRESS: HOST, DATA_PAGE_LOGIN: 'passkeys', ...readers }),
]; // biome-ignore format: two Workers
beforeAll(async () => {
  await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
  at = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
  h = createTestHarness({ workers: both() });
  await h.listen();
}, 60_000);
afterAll(async () => {
  await h.close();
  outside.close();
  rmSync(temp, { recursive: true });
});

const HEADERS = { origin: PAGE, 'x-axp-desk': '1' };
async function call(path: string, body?: object, headers: Record<string, string> = {}, url = PAGE, worker = 'axp-paywall-data') {
  const r = await h.getWorker(worker).fetch(`${url}${path}`, { redirect: 'manual', ...(body ? { method: 'POST', body: JSON.stringify(body), headers: { ...HEADERS, ...headers } } : { headers }) } as never);
  return { status: r.status, text: await r.text(), headers: r.headers as unknown as Headers };
} // biome-ignore format: long lines
const say = async (path: string, body: object = {}, cookie = '') => {
  const r = await call(path, body, cookie ? { cookie } : {});
  const said = JSON.parse(r.text) as { code: string; [more: string]: unknown };
  return { ...said, cookie: r.headers.get('set-cookie') } as { code: string; cookie: string | null; [more: string]: unknown };
};
const NOTHING = { status: 404, text: '{"code":"unknown"}' };
const mac = new Passkey(PAGE);
let cookie = '';

test('while AXP’s key works nobody gets in; when Cloudflare refuses it three times the wallet’s owner does', async () => {
  expect(await say('/door/state')).toMatchObject({ code: 'ok', state: 'waiting', first: false });
  expect(seen).toEqual([{ url: '/accounts/acc/workers/scripts', key: `Bearer ${KEY}` }]);
  expect(await say('/door/first')).toMatchObject({ code: 'not_taken' });
  cloudflare = 401;
  for (const state of ['waiting', 'waiting', 'taken']) {
    await new Promise((r) => setTimeout(r, 5_050));
    expect(await say('/door/state')).toMatchObject({ state });
  }
  expect(await say('/door/state')).toMatchObject({ first: true, payTo: wallet.address });
  const made = mac.make((await say('/door/first')).challenge as string);
  const t = await say('/door/first_text', { made });
  const said = await say('/door/first_in', { ticket: t.ticket, signature: wallet.sign(t.text as string), answer: mac.use(t.challenge as string), label: 'Mac' });
  expect(said.code).toBe('ok');
  expect(said.cookie).toMatch(/^__Host-axp=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200$/);
  cookie = (said.cookie as string).split(';')[0] as string;
}, 40_000); // biome-ignore format: long lines

test('who is in works with the pages, under a number and not under a name', async () => {
  const s = await say('/api/settings', {}, cookie);
  expect(s).toMatchObject({ code: 'ok', payTo: wallet.address, lowestPrice: '1', address: OWN, people: [] });
  expect(s.names).toEqual({ [s.who as string]: 'Maya' });
  expect(await say('/api/take_over', {}, cookie)).toMatchObject({ code: 'ok' });
  expect(await say('/api/company', { name: 'Company', url: 'https://www.company.example/' }, cookie)).toMatchObject({ code: 'ok' });
  expect((await say('/api/all', {}, cookie)).pages).toHaveLength(1);
  const file = await h.getWorker('axp-paywall-data').fetch(`${PAGE}/api/upload`, { method: 'POST', body: 'name,price\nChair,77123\n', headers: { ...HEADERS, cookie, 'x-axp-file': encodeURIComponent(JSON.stringify({ page: A, name: 'a.csv', rows: 1, type: 'text/csv' })) } } as never);
  const up = await file.text();
  expect(up).toContain('"ok"');
  const draft = { ...NO_DRAFT, title: 'Prices of chairs', text: 'We measure prices.' };
  expect(await say('/api/publish', { page: A, draft, file: (JSON.parse(up) as { file: string }).file, check: 'compared' }, cookie)).toMatchObject({ code: 'ok' });
  expect(((await say('/api/history', {}, cookie)).entries as { by: string }[])[0]?.by).toBe(s.who);
  for (let i = 0; i < 40 && !(await call('/prices', undefined, {}, `http://${OWN}`, 'axp-paywall')).text.includes('Prices of chairs'); i++) await new Promise((r) => setTimeout(r, 250));
  const seenByVisitors = await call('/prices', undefined, {}, `http://${OWN}`, 'axp-paywall');
  expect(seenByVisitors.text).toContain('Prices of chairs');
  expect(seenByVisitors.text).not.toContain('77123');
}, 30_000); // biome-ignore format: long lines

test('a stranger sees the same page as everybody and learns nothing', async () => {
  const [mine, theirs] = [await call('/', undefined, { cookie }), await call('/')];
  expect(theirs).toMatchObject({ status: 200, text: mine.text });
  expect(theirs.text).toContain('data-login="passkeys"');
  expect(theirs.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(await say('/door/state')).toEqual({ code: 'ok', state: 'taken', in: false, first: false, cookie: null });
  for (const what of ['settings', 'all', 'history', 'upload', 'publish']) for (const c of ['', `__Host-axp=${'x'.repeat(43)}`, cookie.replace('__Host-', ''), `x${cookie}`]) expect([what, c, await call(`/api/${what}`, {}, { cookie: c })]).toMatchObject([what, c, NOTHING]);
  for (const path of ['/.axp/key', '/api/settings', '/door/state', '/x']) expect(await call(path)).toMatchObject(NOTHING);
  expect(JSON.parse((await call('/.axp/version')).text)).toEqual({ code: 'ok', version: VERSION });
}); // biome-ignore format: long lines

test('a question from another page of the same account, without our header, or at another address', async () => {
  for (const path of ['/api/all', '/door/devices']) {
    for (const headers of [{ origin: 'http://localhost:4322' }, { origin: 'null' }, { origin: '' }, { 'x-axp-desk': '' }]) expect(await call(path, {}, { cookie, ...headers })).toMatchObject(NOTHING);
    for (const url of ['http://localhost:4322', 'https://localhost:4321', `http://7f3a-${HOST}`]) expect(await call(path, {}, { cookie, origin: url }, url)).toMatchObject(NOTHING);
  }
  expect(await call('/door/in', { answer: 'x'.repeat(40_000) })).toMatchObject(NOTHING);
}); // biome-ignore format: long lines

test('the readers’ part says that there is a data page, and answers for it nowhere', async () => {
  expect(JSON.parse((await call('/.axp/key', undefined, {}, `http://${OWN}`, 'axp-paywall')).text)).toMatchObject({ dataPage: true });
  for (const path of ['/', '/app.js']) expect(await call(path, undefined, {}, PAGE, 'axp-paywall')).toMatchObject(NOTHING);
  expect(await call('/api/settings', {}, { cookie }, PAGE, 'axp-paywall')).toMatchObject(NOTHING);
});

test('START_AGAIN: signed out, the wallet counts again, and the pages are still there', async () => {
  await h.update({ workers: both({}, { START_AGAIN: 'another word' }) });
  expect(await call('/api/all', {}, { cookie })).toMatchObject(NOTHING);
  expect(await say('/door/state')).toMatchObject({ state: 'taken', in: false, first: true, payTo: wallet.address });
  const made = mac.make((await say('/door/first')).challenge as string);
  const t = await say('/door/first_text', { made });
  const said = await say('/door/first_in', { ticket: t.ticket, signature: wallet.sign(t.text as string), answer: mac.use(t.challenge as string), label: 'Mac' });
  cookie = (said.cookie as string).split(';')[0] as string;
  expect((await say('/api/all', {}, cookie)).pages).toMatchObject([{ id: A, now: 1, front: { title: 'Prices of chairs' } }]);
}, 40_000); // biome-ignore format: long lines

test.each([
  ['with Cloudflare’s login chosen', { DATA_PAGE_LOGIN: 'a1b2c3' }],
  ['when the readers’ part means another page', { DATA_PAGE_ADDRESS: 'localhost:9999' }],
])('no passkey works %s', async (_, readers) => {
  await h.update({ workers: both(readers, { START_AGAIN: 'another word' }) });
  expect(await say('/door/state', {}, cookie)).toMatchObject({ code: 'not_ready' });
  expect(await call('/api/all', {}, { cookie })).toMatchObject(NOTHING);
  expect(await say('/door/in', { answer: mac.use((await say('/door/sign_in')).challenge as string) })).toMatchObject({ code: 'not_ready' });
}, 40_000); // biome-ignore format: long lines
