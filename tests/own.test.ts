// The program as the whole server of an address: the page its owner wrote, the offer in it, and nothing else that anybody could get out.

import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type FrontPage, frontHtml, frontPage, keptFrontPages, type Message, NETWORK, sign, TEST_USDC } from '@axp/core';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createTestHarness } from 'wrangler';
import { address } from './fixtures.ts';
import { makeKeys } from './keys.ts';

const keys = await makeKeys();
const siteId = randomUUID();
const now = () => Math.floor(Date.now() / 1000);
const PRICES: FrontPage = {
  title: 'Prices of <things>',
  from: { name: 'Shop & Co', url: 'https://www.example.com/?a=1&b="2"' },
  text: ['We measure prices.', '<script>alert(1)</script> & </main>'],
  sample: { caption: 'Two of 40', head: ['Thing', 'Price'], rows: [['Lamp', '12'], ['<img src=x onerror=alert(1)>', '"9"']] },
  notes: ['Measured in December.'],
}; // biome-ignore format: one page
const PAGE_ID = randomUUID();
const SECRET = 'Chair,77';
type Kv = { put(k: string, v: string, o?: object): Promise<void>; delete(k: string): Promise<void> };
let worker: ReturnType<typeof createTestHarness>;
let url: string;
let kv: Kv;
/** Stands where a website behind the Worker would be. It must never be asked. */
const asked: string[] = [];
const behind = createServer((req, res) => {
  asked.push(req.url ?? '');
  res.end('the website behind');
});
const get = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`${url}${path}`, { redirect: 'manual', ...init });
  return { status: r.status, text: await r.text(), headers: r.headers };
};
let version = 0;
async function tell(path = '/prices', resourceId = PAGE_ID) {
  version++;
  const config = await sign('config', {
    v: 1, siteId, version, expiresAt: now() + 3600,
    resources: [{ resourceId, publicPath: path, title: 'All 40 prices', contentHash: `sha256:${'a'.repeat(64)}`, priceAtomic: '10000', sponsored: true }],
  }, keys.site); // biome-ignore format: one message
  const item: Message<'offers'>['items'][0] = {
    offerId: 'abcdef123456', resourceId, priceAtomic: '10000', asset: TEST_USDC, network: NETWORK, advertiserName: 'Acme', line: 'A fact.',
    linkKey: 'a'.repeat(43), showUntil: now() + 600, honourUntil: now() + 900, templateVersion: 2,
  }; // biome-ignore format: one offer
  const offers = await sign('offers', { v: 1, siteId, version, issuedAt: now(), items: [item] }, keys.site);
  return (await fetch(`${url}/.axp/update`, { method: 'POST', body: JSON.stringify({ keys: keys.jws, config, offers }) })).status;
}
beforeAll(async () => {
  await new Promise<void>((r) => behind.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(behind.address() as AddressInfo).port}`;
  worker = createTestHarness({
    workers: [
      {
        configPath: join(import.meta.dirname, '../packages/paywall/wrangler.jsonc'),
        vars: {
          AXP_ROOT_KEY: keys.root.x, SITE_ID: siteId, PAY_TO: address(), LOWEST_PRICE: '1', FACILITATOR_URL: at, AXP_URL: at, ORIGIN: at, OWN_ADDRESS: 'data.example.com',
        }, // biome-ignore format: one Worker
      },
    ],
  });
  url = (await worker.listen()).url.origin;
  kv = (await worker.getWorker<{ DATA: Kv }>('axp-paywall').getEnv()).DATA;
  await kv.put('front', JSON.stringify({ '/prices': { ...PRICES, id: PAGE_ID } }));
  await kv.put(`sha256:${'a'.repeat(64)}`, SECRET, { metadata: { type: 'text/csv' } });
  await kv.put('pages', JSON.stringify({ word: 'random-word', pages: {} }));
}, 60_000);
afterAll(async () => {
  await worker?.close();
  behind.close();
});

describe('the page', () => {
  test('without an offer it says that there is more', () => {
    const html = frontHtml(PRICES);
    expect(html).toContain('It is locked and cannot be opened right now.');
    expect(html).not.toContain('data-axp-offer');
  });
  test('with an offer: first the short line, then the page, then the offer', async () => {
    expect(await tell()).toBe(200);
    // The list of offers is kept for a minute at the edge; on a laptop it is there at once.
    const page = await vi.waitFor(async () => {
      const p = await get('/prices');
      expect(p.text).toContain('data-axp-offer');
      return p;
    });
    const order = ['Shop &amp; Co</a></p>', '<h1>Prices of &lt;things&gt;</h1><p data-axp-offer="6">Acme pays', '<p>We measure prices.', '<table>', 'Measured in December.', '<section data-axp-offer="6">', '</main>', '<footer>']; // biome-ignore format: one order
    const places = order.map((s) => page.text.indexOf(s));
    expect(places.every((p) => p >= 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(page.text).not.toContain('cannot be opened right now');
    const link = /href="([^"]+\/\.axp\/o\/[^"]+)"/.exec(page.text)?.[1];
    expect(link).toMatch(new RegExp(`^${url}/\\.axp/o/abcdef123456/[a-z2-7]{20}$`));
    expect((await get('/prices')).text).not.toContain(link); // a new link for every view
    expect(page.headers.get('cache-control')).toBe('private, no-store');
    expect(page.headers.get('x-robots-tag')).toBe(null); // search engines may keep the page
    expect((await get('/prices?utm=x')).text).toContain('data-axp-offer');
  });
  test('nothing the owner pastes becomes code, and nothing could run', async () => {
    const { text, headers } = await get('/prices');
    expect(text).not.toMatch(/<script|<img|"9"/);
    expect(text).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;/main&gt;');
    expect(text).toContain('href="https://www.example.com/?a=1&amp;b=');
    expect(headers.get('content-security-policy')).toMatch(/^default-src 'none'; style-src 'sha256-[^']+'; .*sandbox$/);
    for (const bad of ['javascript:alert(1)', 'http://www.example.com', 'data:text/html,x'])
      expect(frontPage.safeParse({ ...PRICES, from: { name: 'x', url: bad } }).success, bad).toBe(false);
    expect(frontPage.safeParse({ ...PRICES, html: '<b>' }).success).toBe(false);
    for (const path of ['/.axp/o/x', 'prices', '//x.example', '/a?b', '/robots.txt', '/sitemap.xml'])
      expect(keptFrontPages.safeParse({ [path]: { ...PRICES, id: PAGE_ID } }).success, path).toBe(false);
  });
  test('a page that a newer version wrote, with fields that this one does not know, still opens after going back', async () => {
    const more = { ...PRICES, from: { ...PRICES.from, logo: 'x' }, sample: { ...PRICES.sample, unit: 'x' }, since: 1, id: PAGE_ID };
    expect(frontHtml(more as FrontPage)).toBe(frontHtml(PRICES));
    const all = { '/prices': more };
    expect(keptFrontPages.safeParse(all).data).toEqual(all); // and nothing gets lost when this version writes them again
    expect(frontPage.safeParse(more).success).toBe(false); // from a person's own file it is a slip
  });
  test('every single field is made safe', () => {
    const bad = (n: number) => `<i>${n}</i>"&`;
    const html = frontHtml({
      title: bad(1),
      from: { name: bad(2), url: 'https://www.example.com/?a="<i>' },
      text: [bad(3)],
      sample: { caption: bad(4), head: [bad(5)], rows: [[bad(6)]] },
      notes: [bad(7)],
    });
    expect(html).not.toContain('<i>');
    for (let n = 1; n <= 7; n++) expect(html, String(n)).toContain(`&lt;i&gt;${n}&lt;/i&gt;&quot;&amp;`);
  });
  test('a first page without a sample or notes is whole too', () => {
    const { sample: _, ...rest } = PRICES;
    const html = frontHtml({ ...rest, notes: [] });
    expect(html).not.toMatch(/undefined|<table|<ul|<h2>About/);
  });
});

describe('the rest of the address', () => {
  test('the start lists the pages, assistants may come in, and everything else is plainly not there', async () => {
    const start = await get('/');
    expect([start.status, start.text.includes('<a href="/prices">Prices of &lt;things&gt;</a>, by Shop &amp; Co')]).toEqual([200, true]);
    expect((await get('/robots.txt')).text).toBe(
      `User-agent: *\nAllow: /\n\nUser-agent: Cloudflare-Verifier\nDisallow: /.axp/\n\nSitemap: ${url}/sitemap.xml\n`, // Cloudflare passes on no addresses that its checker may not open
    );
    const map = await get('/sitemap.xml');
    expect([map.headers.get('content-type'), map.text.match(/<loc>[^<]+/g)]).toEqual(['application/xml; charset=utf-8', [`<loc>${url}/prices`]]);
    for (const path of ['/price', '/Prices', '/prices/x', '/%zz', '/__proto__', '/constructor', '/favicon.ico', '/index.html'])
      expect((await get(path)).status, path).toBe(404);
    // Another spelling of the same page leads to it, and only to an address of ours.
    for (const [path, to] of [['/prices/', '/prices'], ['/prices///?a=1', '/prices?a=1'], ['/%70rices', '/prices']])
      expect([(await get(path as string)).status, (await get(path as string)).headers.get('location')], path).toEqual([308, to]);
    const head = await get('/prices', { method: 'HEAD' });
    expect([head.status, head.text]).toEqual([200, '']);
    expect((await get('/prices', { method: 'POST', body: 'x' })).status).toBe(405);
  });
  test('the locked data and the lists in the storage have no address, and nobody behind us is ever asked', async () => {
    const hash = `sha256:${'a'.repeat(64)}`;
    for (const path of [`/${hash}`, `/${encodeURIComponent(hash)}`, `/.axp/${hash}`, `/.axp/data/${hash}`, '/pages', '/front', '/shown', '/.axp/front', '/.axp/', '/.AXP/pages', '/%2eaxp/pages', '//.axp/key']) {
      const r = await get(path);
      expect([path, r.status]).toEqual([path, 404]);
      expect(r.text).not.toMatch(/Chair|random-word|linkKey/);
    }
    expect(asked).toEqual([]);
    expect(JSON.parse((await get('/.axp/key')).text)).toMatchObject({ siteId, own: true }); // ours still answers
  });
}); // biome-ignore format: long lines

describe('when something is wrong', () => {
  type Env = { DATA: { get(k: string): Promise<unknown> }; OWN_ADDRESS: string };
  // By a name the type check cannot follow: these files belong to a Worker, with types of its own.
  const load = async () => {
    vi.resetModules();
    return (await import(['../packages/paywall/src', 'own.ts'].join('/'))) as {
      ownAddress(r: Request, env: Env): Promise<Response>;
      placeOf(url: URL, own: string): string;
    };
  };
  const ask = (path = '/prices') => new Request(`https://data.example.com${path}`);
  test('going back: a page with fields that a newer version added still opens', async () => {
    const { ownAddress } = await load();
    const more = { ...PRICES, from: { ...PRICES.from, logo: 'x' }, since: 1, id: PAGE_ID };
    const env = { OWN_ADDRESS: 'data.example.com', DATA: { get: async (k: string) => (k === 'front' ? { '/prices': more } : null) } };
    expect((await ownAddress(ask(), env)).status).toBe(200);
  });
  test('the storage fails: the last page goes on, and without one nothing that looks like "gone"', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let answer: () => Promise<unknown> = async () => ({ '/prices': { ...PRICES, id: PAGE_ID } });
      const env = { OWN_ADDRESS: 'data.example.com', DATA: { get: async (k: string) => (k === 'front' ? answer() : null) } };
      const { ownAddress } = await load();
      const fails = async () => {
        throw new Error('the free day is used up');
      };
      answer = fails;
      const nothing = await ownAddress(ask(), env);
      // Search engines would keep the words of a 200, and drop a page that says noindex.
      expect([nothing.status, nothing.headers.get('retry-after'), nothing.headers.get('x-robots-tag'), await nothing.text()]).toEqual([503, '60', null, expect.stringContaining('This page did not load')]);
      expect((await ownAddress(ask('/sitemap.xml'), env)).status).toBe(503);
      expect((await ownAddress(ask('/robots.txt'), env)).status).toBe(200);
      answer = async () => ({ '/prices': { ...PRICES, id: PAGE_ID } });
      expect(await (await ownAddress(ask(), env)).text()).toContain('We measure prices.');
      for (const bad of [fails, async () => ({ '/prices': { title: 'half a page' } })]) {
        answer = bad;
        vi.advanceTimersByTime(61_000);
        expect(await (await ownAddress(ask(), env)).text()).toContain('We measure prices.');
      }
      answer = async () => ({ '/prices': { ...PRICES, id: PAGE_ID, text: ['New text.'] } });
      vi.advanceTimersByTime(61_000);
      expect(await (await ownAddress(ask(), env)).text()).toContain('New text.');
    } finally {
      vi.useRealTimers();
      log.mockRestore();
    }
  });
  test('everything only on its own name: elsewhere it passes on, on workers.dev it is shut, and links begin with https', async () => {
    const { placeOf, ownAddress } = await load();
    const own = 'data.example.com';
    const at = (u: string, o = own) => placeOf(new URL(u), o);
    expect([at('https://data.example.com/x'), at('http://data.example.com/x'), at('http://127.0.0.1:8820/')]).toEqual(['whole', 'whole', 'whole']);
    expect([at('https://data.example.com:8443/'), at('https://data.example.com./')]).toEqual(['whole', 'whole']); // passing on would ask ourselves
    // An old route on the company's website must never show our "no page here".
    expect([at('https://www.example.com/prices'), at('https://data.example.com.evil.example/'), at('https://notworkers.dev/')]).toEqual(['front', 'front', 'front']);
    expect(at('https://axp-data-x.someone.workers.dev/.axp/key')).toBe('shut');
    expect(at('https://axp-data-x.someone.workers.dev./.axp/key')).toBe('shut'); // the same host, written with a dot at the end
    expect([at('https://data.example.com/', ''), at('http://127.0.0.1/', ''), at('https://x.workers.dev/', '')]).toEqual(['front', 'front', 'front']);
    const env = { OWN_ADDRESS: own, DATA: { get: async (k: string) => (k === 'front' ? { '/prices': { ...PRICES, id: PAGE_ID } } : null) } };
    for (const path of ['/robots.txt', '/sitemap.xml'])
      expect(await (await ownAddress(new Request(`http://data.example.com${path}`), env)).text()).toContain('https://data.example.com/');
  });
  test('the offer for one page never stands on another, whatever AXP mixes up', async () => {
    const shown = (resourceId: string) => ({ '/prices': { resourceId, offerId: 'abcdef123456', advertiserName: 'Acme', line: 'A fact.', linkKey: 'a'.repeat(43), priceAtomic: '1', title: 'T', until: now() + 60 } });
    const page = async (id: string) => {
      const env = { OWN_ADDRESS: 'data.example.com', LOWEST_PRICE: '1', PAY_TO: address(), DATA: { get: async (k: string) => (k === 'front' ? { '/prices': { ...PRICES, id: PAGE_ID } } : shown(id)) } };
      const { ownAddress } = await load();
      return (await ownAddress(ask(), env)).text();
    };
    expect(await page(PAGE_ID)).toContain('https://data.example.com/.axp/o/abcdef123456/');
    expect(await page(randomUUID())).toContain('cannot be opened right now');
  });
  test('many page views read the storage once a minute, so that paid opens keep their share of its free day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const reads: string[] = [];
      const env = { OWN_ADDRESS: 'data.example.com', DATA: { get: async (k: string) => {
        reads.push(k);
        return k === 'front' ? { '/prices': { ...PRICES, id: PAGE_ID } } : null; // no offers yet
      } } };
      const { ownAddress } = await load();
      for (let i = 0; i < 20; i++) await ownAddress(ask(), env);
      expect(reads).toEqual(['front', 'shown']);
      for (const path of ['/nothing', '/robots.txt', '/']) await ownAddress(ask(path), env);
      expect(reads.length).toBe(2);
      vi.advanceTimersByTime(61_000);
      await ownAddress(ask(), env);
      expect(reads.length).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });
  test('a slow storage keeps nobody waiting for news of a page that we have', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let slow = false;
      const env = {
        OWN_ADDRESS: 'data.example.com',
        DATA: { get: (k: string) => new Promise((r) => setTimeout(r, slow ? 2_500 : 0, k === 'front' ? { '/prices': { ...PRICES, id: PAGE_ID } } : null)) },
      };
      const { ownAddress } = await load();
      await ownAddress(ask(), env);
      slow = true;
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
      const start = performance.now();
      expect((await ownAddress(ask(), env)).status).toBe(200);
      expect(performance.now() - start).toBeLessThan(1_500);
    } finally {
      log.mockRestore();
      vi.restoreAllMocks();
    }
  });
  test('thousands of "/" cost no time', async () => {
    const { ownAddress } = await load();
    const env = { OWN_ADDRESS: 'data.example.com', DATA: { get: async () => ({ '/prices': { ...PRICES, id: PAGE_ID } }) } };
    const start = performance.now();
    expect((await ownAddress(ask(`/${'/'.repeat(15_000)}x`), env)).status).toBe(404);
    expect(performance.now() - start).toBeLessThan(30);
  });
}); // biome-ignore format: long lines
