// Data that our program fetches live from the publisher's own site, at an address of its own beside it. The site has a paywall, and we have a key.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { type Looked, readLive, typed } from '../packages/paywall/src/live.ts';
import { PaidOpen } from '../packages/paywall/src/open.ts';

const KEY = 'read-only-key-of-the-publisher-0123456789';
type Site = (q: IncomingMessage, r: ServerResponse) => unknown;
const json = (r: ServerResponse, body: string, status = 200) => r.writeHead(status, { 'content-type': 'application/json' }).end(body);
const now = 100;
const good: Site = (_, r) => json(r, `{"price": ${now}}`);
let answer = good;
const theirs = createServer((q, r) => {
  if (q.headers.authorization !== `Bearer ${KEY}`) return void json(r, '{"error":"pay first"}', 402);
  answer(q, r);
});
let url: string;
beforeAll(async () => {
  await new Promise<void>((done) => theirs.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(theirs.address() as AddressInfo).port}`;
});
beforeEach(() => {
  answer = good;
});
afterAll(() => {
  theirs.closeAllConnections();
  theirs.close();
});

describe('one look at the site', () => {
  const look = (key: string | undefined = KEY) => readLive({ address: `${url}/now.json`, has: ['price'] }, key);
  const data = (r: Looked) => {
    if ('why' in r) throw new Error(r.why);
    return r;
  };
  test('gives the bytes as they are', async () => {
    answer = (_, r) => json(r, '{ "price":1.50, "of":"caf\\u00e9" }');
    const { body, type, fields } = data(await look());
    expect(fields).toEqual(['price', 'of']);
    expect([new TextDecoder().decode(body), type]).toEqual(['{ "price":1.50, "of":"caf\\u00e9" }', 'application/json']);
  });
  test('everything else is no data, and the reason holds nothing that the site said but its number', async () => {
    const html = (status: number) => (_: unknown, r: ServerResponse) => r.writeHead(status, { 'content-type': `text/${KEY}` }).end('x');
    const tries: [object, Site][] = [
      [{ why: 'moved', status: 302 }, (q, r) => (q.url === '/now.json' ? r.writeHead(302, { location: '/other' }).end() : json(r, '{"price":1}'))],
      [{ why: 'status', status: 500 }, html(500)],
      [{ why: 'refused', status: 401 }, (_, r) => json(r, `{"error":"${KEY}"}`, 401)],
      [{ why: 'pay', status: 402 }, html(402)],
      [{ why: 'forbidden', status: 403 }, html(403)],
      [{ why: 'nothing', status: 404 }, html(404)],
      [{ why: 'nothing', status: 410 }, html(410)],
      [{ why: 'too_often', status: 429 }, html(429)],
      [{ why: 'not_json' }, html(200)],
      [{ why: 'not_json' }, (_, r) => json(r, 'try later')],
      [{ why: 'not_json' }, (_, r) => json(r, '')],
      [{ why: 'field', field: 'price' }, (_, r) => json(r, '{"error":"limit reached"}')],
      [{ why: 'not_object' }, (_, r) => json(r, 'null')],
      [{ why: 'not_object' }, (_, r) => json(r, '[{"price":1}]')],
      [{ why: 'too_large' }, (_, r) => json(r, `{"price":"${'x'.repeat(1_900_000)}"}`)],
      [{ why: 'no_connection' }, (_, r) => r.destroy()],
    ];
    for (const [why, site] of tries) {
      answer = site;
      expect(await look()).toEqual(why);
    }
    answer = (_, r) => r.writeHead(200, { 'content-type': 'application/json' }).write('{'); // and never goes on
    const from = Date.now();
    expect(await look()).toEqual({ why: 'slow' });
    expect(Date.now() - from).toBeLessThan(2_600);
  }); // biome-ignore format: long lines
  test('without a key it asks as a stranger does', async () => {
    expect(await readLive({ address: `${url}/now.json`, has: [] }, undefined)).toEqual({ why: 'pay', status: 402 });
  });
  test('an answer that holds the key is no data, however it is written', async () => {
    const key = 'ab/cd+ef==0123456789"x\\y';
    const plain = JSON.stringify(key);
    const site = createServer((_, r) => void json(r, body));
    let body = '';
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    const at = { address: `http://127.0.0.1:${(site.address() as AddressInfo).port}/`, has: ['price'] };
    for (const said of [
      `{"price":${plain}}`,
      `{"price":${plain.replace('/', '\\/')}}`,
      `{"price":${plain.replace('a', '\\u0061')}}`,
      `{"price":"/next?key=${encodeURIComponent(key)}"}`,
      `{"price":"/next?key=${encodeURIComponent(key).toLowerCase()}"}`,
      `{"price":[{"k":${plain}}]}`,
      `{"price":1,${plain}:1}`,
      `{"price":1,"next":${plain},"next":"x"}`, // JSON.parse sees only the second
    ]) {
      body = said;
      expect(await readLive(at, key), said).toEqual({ why: 'repeats' });
    }
    body = '{"price":"ab/cd"}';
    expect(data(await readLive(at, key)).type).toBe('application/json');
    site.close();
  });
});

test('what somebody typed is looked at before anything is sent', () => {
  const own = ['data.shop.example', 'axp-data.shop.workers.dev'];
  const t = (address: string, key = KEY) => typed(address, key, own);
  expect(t(' https://API.shop.example/d?x=1#part ')).toEqual({ address: 'https://api.shop.example/d?x=1' });
  for (const key of ['', `“${KEY}”`, `${KEY}\n`, `${KEY} x`, `${KEY}\u0000`]) expect(t('https://a.example/', key)).toEqual({ why: 'bad_key' });
  expect(t('https://a.example/', 'x'.repeat(15))).toEqual({ why: 'short_key' });
  for (const at of ['', 'a.example/d', 'http://a.example/d', 'ftp://a.example/', 'https://me@a.example/', 'https://me:pw@a.example/']) expect(t(at), at).toEqual({ why: 'bad_address' });
  for (const at of ['https://data.shop.example/x', 'https://DATA.shop.example./x', 'https://data.shop.example:8443/', 'https://axp-data.shop.workers.dev/']) expect(t(at), at).toEqual({ why: 'own_address' });
  const key = 'ab/cd+ef==0123456789';
  for (const at of [`https://a.example/?key=${key}`, `https://a.example/?key=${encodeURIComponent(key)}`, `https://a.example/#${key}`]) expect(t(at, key), at).toEqual({ why: 'key_in_address' });
}); // biome-ignore format: long lines

test('how long the copy of an open is kept: not at all without a payment, an hour after one, four days while it is unclear', () => {
  const [HOUR, DAY] = [3_600_000, 86_400_000];
  const kept = (open: object) => new PaidOpen({ get: () => ({ at: 5, ...open }) } as never, '', {} as never).needed();
  expect(kept({ state: 'closed' })).toBe(0);
  expect(kept({ state: 'settled', claim: {}, paid: { at: 9 } })).toBe(9 + HOUR);
  for (const state of ['quoted', 'claimed', 'settling', 'unknown']) expect(kept({ state }), state).toBe(5 + 4 * DAY);
  expect(kept({ state: 'closed', claim: {} })).toBe(5 + 4 * DAY); // AXP may still show that it was paid
});
