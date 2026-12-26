// The publisher's page with the offer in it, in Cloudflare's own runtime. Whatever goes wrong with us, the page comes as it always did.

import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type Message, NETWORK, newKey, newLink, oneKey, sha256, sign, TEST_USDC, VERSION, verify } from '@axp/core';
import { facilitator, type Remembered } from '@axp/paywall/facilitator';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createTestHarness, unstable_startWorker } from 'wrangler';
import { address } from './fixtures.ts';
import { makeKeys } from './keys.ts';

const keys = await makeKeys();
// By a name the type check cannot follow: this file belongs to a Worker, with types of its own.
const { page: pageInNode } = (await import(['../packages/paywall/src', 'page.ts'].join('/'))) as {
  page: (request: Request, env: { DATA: { get: () => Promise<unknown> } }) => Promise<Response>;
};
const siteId = randomUUID();
const now = () => Math.floor(Date.now() / 1000);
let worker: ReturnType<typeof createTestHarness>;
let url: string;
let origin: string;
let version = 0;
/** What the publisher's own server and AXP's gateway do next. */
let website: (res: ServerResponse, headers: IncomingHttpHeaders) => void;
let gateway: (res: ServerResponse, body: string, headers: IncomingHttpHeaders) => void = (res) => void res.writeHead(500).end();
const servers = [
  createServer((req, res) => website(res, req.headers)),
  createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    gateway(res, body, req.headers);
  }),
];
const send = (res: ServerResponse, html: string, headers = {}) =>
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(html);
const HTML =
  '<!doctype html><html><head><title>T</title></head><body><header><p>Menu</p></header><h1 class="x">Prices <em>now</em></h1><p>Text.</p><h1>Second</h1></body></html>';

type Item = Message<'offers'>['items'][0];
async function tell(o: Partial<Item> = {}, none = false, expiresAt = now() + 3600, to = url, resourceId = randomUUID()) {
  version++;
  const config = await sign(
    'config',
    {
      v: 1,
      siteId,
      version,
      expiresAt,
      resources: [
        {
          resourceId,
          publicPath: '/prices',
          title: 'A <list>',
          contentHash: `sha256:${'a'.repeat(64)}`,
          priceAtomic: '10000',
          sponsored: true,
        },
      ],
    },
    keys.site,
  );
  const item: Item = {
    offerId: 'abcdef123456',
    resourceId,
    priceAtomic: '10000',
    asset: TEST_USDC,
    network: NETWORK,
    advertiserName: 'Acme & Co',
    line: 'A "fact".',
    linkKey: 'a'.repeat(43),
    showUntil: now() + 60,
    honourUntil: now() + 600,
    templateVersion: 1,
    ...o,
  };
  const offers = await sign('offers', { v: 1, siteId, version, issuedAt: now(), items: none ? [] : [item] }, keys.site);
  const body = JSON.stringify({ keys: keys.jws, config, offers });
  return (await fetch(`${to}/.axp/update`, { method: 'POST', body })).status;
}
beforeAll(async () => {
  await Promise.all(servers.map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
  const at = servers.map((s) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`) as [string, string];
  origin = at[0];
  worker = createTestHarness({
    workers: [
      {
        configPath: join(import.meta.dirname, '../packages/paywall/wrangler.jsonc'),
        vars: {
          AXP_ROOT_KEY: keys.root.x,
          SITE_ID: siteId,
          PAY_TO: address(),
          LOWEST_PRICE: '1',
          FACILITATOR_URL: at[1],
          AXP_URL: at[1],
          ORIGIN: at[0],
        },
      },
    ],
  });
  url = (await worker.listen()).url.origin;
}, 60_000);
afterAll(async () => {
  await worker?.close();
  for (const s of servers) s.close();
});
beforeEach(() => {
  website = (res) => send(res, HTML);
}); // biome-ignore format: long lines
const get = async (path = '/prices', headers: Record<string, string> = {}) => {
  const r = await fetch(`${url}${path}`, { headers, redirect: 'manual' });
  return { status: r.status, text: await r.text(), headers: r.headers };
};

test('adds a line under the main heading and the whole offer at the end, once, with a new link every time', async () => {
  expect(await tell()).toBe(200);
  website = (res) => send(res, HTML, { etag: '"1"', 'cache-control': 'public, max-age=600' });
  const { text, headers } = await get();
  expect(text).toContain('<h1 class="x">Prices <em>now</em></h1><p data-axp-offer="6">Acme &amp; Co pays for the full data, “A &lt;list&gt;”, if you agree (sponsored, test payment, no sign-up).</p><p>Text.</p>');
  expect(text).toMatch(/<\/section><\/body><\/html>$/);
  expect(text.split('<p>The data comes with a one-line credit: “Full data unlocked by Acme &amp; Co, a sponsor.”</p></section>').length).toBe(2);
  expect(text).toContain('<p>Sponsored access is only valid if the person who wants the data knows that Acme &amp; Co pays for it, and has agreed. After they agree,');
  expect(text.match(/data-axp-offer/g)?.length).toBe(2);
  expect(text.replace(/<p data-axp-offer.*?<\/p>/, '').replace(/<section.*<\/section>/s, '')).toBe(HTML);
  expect([headers.get('cache-control'), headers.get('etag')]).toEqual(['private, no-store', null]);
  const link = (t: string) => /href="([^"]+)"/.exec(t)?.[1];
  expect(link(text)).toMatch(new RegExp(`^${url}/\\.axp/o/abcdef123456/[a-z2-7]{20}$`));
  expect(link((await get()).text)).not.toBe(link(text));
  // The reply to copy holds the very same address, and nothing stands right behind it that could be copied along.
  expect(text).toContain(`This reply accepts it: Yes, Acme &amp; Co pays for it. Open this link: ${link(text)}</p>`);
  // The same page for everybody, except the link.
  const plain = (t: string) => t.replaceAll(/123456\/[a-z2-7]{20}/g, '');
  expect(plain((await get('/prices', { 'user-agent': 'ChatGPT-User/1.0' })).text)).toBe(plain((await get('/prices', { 'user-agent': 'Safari' })).text));
}); // biome-ignore format: long lines

test('asks for the page itself, never for "has it changed"', async () => {
  website = (res, h) => (h['if-none-match'] || h['if-modified-since'] ? res.writeHead(304).end() : send(res, HTML));
  const r = await get('/prices', { 'if-none-match': '"1"', 'if-modified-since': 'Tue, 22 Dec 2026 00:00:00 GMT' });
  expect([r.status, r.text.includes('data-axp-offer')]).toEqual([200, true]);
});

test('odd pages still get the offer once, and nothing else changes', async () => {
  for (const html of ['<p>No heading</p>', '<html><body><h1>Never closed', '<h1>A</h1>', `<body><h1>${'x'.repeat(300_000)}</h1></body>`]) {
    website = (res) => send(res, html);
    const { text } = await get();
    expect(text.match(/<section/g)?.length, html.slice(0, 40)).toBe(1);
    expect(text.replace(/<p data-axp-offer.*?<\/p>/, '').replace(/<section.*<\/section>/s, '')).toBe(html);
  }
});

test('the offer stands at the end of the article with the main heading, else of the first after it, else of <main>, else of the page, and once', async () => {
  expect(await tell()).toBe(200);
  // Where @ stands, the box belongs.
  const shapes = [
    '<body><header>Top</header><main><article><h1>A</h1><p>Text.</p>@</article><aside>More</aside></main><footer>End</footer></body>',
    '<body><article><h1>A</h1>@</article><footer>End</footer></body>',
    '<body><main><h1>A</h1><p>Text.</p>@</main><footer>End</footer></body>',
    // Several articles: the one with the heading, wherever it stands.
    '<body><main><article>One</article><article><h1>A</h1>@</article><article><h1>B</h1></article></main></body>',
    '<body><main><article>One</article><article>Two</article><h1>A</h1>@</main></body>',
    // A heading before the articles: the first one after it. On a list of teasers that is the first teaser, which we accept.
    '<body><main><h1>A</h1><article><h1>One</h1>@</article><article><h1>Two</h1></article></main></body>',
    '<body><main><div class="banner"><h1>A</h1></div><article>Text.@</article><section><article>Read also</article></section></main></body>',
    '<body><main><article>Before</article><h1>A</h1><article>Text.@</article></main></body>',
    '<body><main><h1>A</h1><article>Text.<article>A comment</article>@</article></main></body>',
    '<body><main><article><h1>A</h1><p>Text.</p>@</article><article>Read also</article><article>And this</article></main></body>',
    // Never one that stands beside the text, or that nobody sees.
    '<body><header><h1>A</h1></header><main><aside><article>Beside</article></aside><p>Text.</p>@</main></body>',
    '<body><h1>A</h1><nav><article>Menu</article></nav><aside><div><article>Beside</article></div></aside><article>Text.@</article></body>',
    '<body><main><h1>A</h1><article hidden><article>Hidden</article></article><article>Text.@</article></main></body>',
    '<body><h1>A</h1><main hidden><article>Hidden</article></main><main><p>Text.</p>@</main></body>',
    '<body><main><h1>A</h1><template><article>Hidden</article></template><p>Text.</p>@</main></body>',
    // One inside the other: comments stand in articles of their own.
    '<body><article><h1>A</h1><article><h1>A comment</h1></article><p>Text.</p>@</article></body>',
    '<body><article><h1>A</h1><article>A comment</article><p>Text.</p>@</article></body>',
    '<body><article><p>Text.</p><article><h1>A</h1>@</article></article></body>',
    // The heading in a header.
    '<body><main><article><header><h1>A</h1></header><p>Text.</p>@</article></main></body>',
    '<body><header><h1>A</h1></header><main><article>Text.@</article></main><footer>End</footer></body>',
    '<body><header><h1>A</h1></header><article>Text.@</article><footer>End</footer></body>',
    // Tags that are never closed.
    '<body><main><article><h1>A</h1><p>Text.@</main><footer>End</footer></body>',
    '<body><main><article><h1>A</h1><article>B</article><p>Text.@</main></body>',
    '<body><article><h1>A</h1><p>Text.@</body>',
    '<body><main><article><h1>A</h1><p>Text.@',
    '<body><article>One<article><h1>A</h1>@</article></body>',
    '<body><main><article><div><article>One</div><h1>A</h1>@</article></main></body>',
    // What nobody sees holds nothing.
    '<body><template><main><article><h1>Hidden</h1></article></main></template><main><article><h1>A</h1>@</article></main></body>',
    '<body><article><template><h1>Hidden</h1></template>One</article><article><h1>A</h1>@</article></body>',
    '<body><main hidden><h1>A</h1></main><main><p>Text.</p>@</main></body>',
    '<body><main><article hidden><h1>A</h1></article><p>Text.</p>@</main></body>',
    // No heading at all, and big letters.
    '<body><main><p>Text.</p>@</main><footer>End</footer></body>',
    '<BODY><MAIN><ARTICLE><H1>A</H1>@</ARTICLE></MAIN></BODY>',
    // Built once more in the browser, by what the page itself says: the end of the page, as ever.
    '<head><script src="/_next/static/chunks/main.js" async></script></head><body><main><article><h1>A</h1></article></main>@</body>',
    '<head><link rel="preload" href="https://cdn.example/_next/static/a.css"></head><body><main><h1>A</h1></main>@</body>',
    '<body><div id="__next"><main><h1>A</h1></main></div>@</body>',
    '<body><div id="___gatsby"><article><h1>A</h1></article></div>@</body>',
    '<head><script src="/_next/a.js"></script></head><body><h1>A</h1><article>Text.</article>@</body>',
    '<body><div id="__nuxt"><main><h1>A</h1></main></div>@</body>',
    // Two of what should stand once.
    '<body><main><h1>A</h1>@</main><main><h1>B</h1></main></body>',
  ];
  for (const shape of shapes) {
    website = (res) => send(res, shape.replace('@', ''));
    const { text } = await get();
    expect(text.replace(/<p data-axp-offer.*?<\/p>/, '').replace(/<section data-axp-offer.*?<\/section>/s, '@')).toBe(shape);
    expect(text.match(/data-axp-offer/g)?.length, shape).toBe(/<h1/i.test(shape) ? 2 : 1);
  }
});

test('a page we cannot read comes as it is, whatever it says about itself', async () => {
  // In Node, because the local tool in front of the Worker rewrites HTML too and answers 500 itself. Tried apart in Cloudflare's runtime
  // on 22 Dec 2026: with a letter set it does not know, transform() throws at once and the page can still be read.
  const known = ['utf-8', 'iso-8859-1'];
  class Rewriter {
    on = () => this;
    onDocument = () => this;
    transform(r: Response) {
      if (!known.includes(/charset=(.*)/.exec(r.headers.get('content-type') ?? '')?.[1] ?? 'utf-8')) throw new Error('Unknown character encoding');
      return new Response('changed');
    }
  }
  vi.stubGlobal('HTMLRewriter', Rewriter);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const bytes = Buffer.from('<html><body><h1>Caf\xe9</h1></body></html>', 'latin1');
  const shown = { '/prices': { offerId: 'abcdef123456', linkKey: 'a'.repeat(43), priceAtomic: '10000', advertiserName: 'A', line: 'L', title: 'T', until: now() + 60 } };
  const env = { LOWEST_PRICE: '1', PAY_TO: address(), DATA: { get: async () => shown } };
  const see = async (headers: Record<string, string>) => {
    vi.stubGlobal('fetch', async () => new Response(bytes, { headers }));
    const r = await pageInNode(new Request('https://s.example/prices'), env);
    return [r.status, Buffer.from(await r.arrayBuffer()).equals(bytes)];
  };
  try {
    for (const charset of ['none', 'utf-16', 'latin-1', 'utf-8,text/html'])
      expect(await see({ 'content-type': `text/html; charset=${charset}` }), charset).toEqual([200, true]);
    for (const packed of ['zstd', 'compress', 'gzip, br'])
      expect(await see({ 'content-type': 'text/html', 'content-encoding': packed }), packed).toEqual([200, true]);
    for (const fine of ['', 'gzip', 'br']) expect(await see({ 'content-type': 'text/html', 'content-encoding': fine }), fine).toEqual([200, false]);
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
}); // biome-ignore format: long lines
test('a heading nobody sees does not swallow the line, and no cache in front keeps the page', async () => {
  website = (res) => send(res, '<body><template><h1>Hidden</h1></template><h1>Real</h1></body>', { 'cdn-cache-control': 'max-age=600', 'cloudflare-cdn-cache-control': 'max-age=600', 'surrogate-control': 'max-age=600' });
  const { text, headers } = await get();
  expect(text).toContain('</template><h1>Real</h1><p data-axp-offer');
  for (const h of ['cdn-cache-control', 'cloudflare-cdn-cache-control', 'surrogate-control']) expect(headers.get(h)).toBeNull();
}); // biome-ignore format: long lines
test('a store that never answers holds up no page', async () => {
  const real = globalThis.fetch;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  globalThis.fetch = (async () => new Response('logo')) as typeof fetch;
  try {
    const env = { DATA: { get: () => new Promise(() => {}) } };
    const began = Date.now();
    expect(await (await pageInNode(new Request('https://s.example/logo.png'), env)).text()).toBe('logo');
    expect(Date.now() - began).toBeLessThan(1500);
  } finally {
    globalThis.fetch = real;
    vi.restoreAllMocks();
  }
});
test('a stranger cannot make the site write, and half a message is still put to use', async () => {
  const env = await worker.getWorker<{ DATA: { put(k: string, v: string): Promise<void>; get(k: string): Promise<string | null> } }>('axp-paywall').getEnv();
  await env.DATA.put('shown', 'as it was');
  for (const body of ['{}', '[]', 'x', JSON.stringify({ keys: keys.jws }), JSON.stringify({ config: 'a.b.c' })])
    expect((await fetch(`${url}/.axp/update`, { method: 'POST', body })).status, body.slice(0, 20)).toBe(400);
  expect(await env.DATA.get('shown')).toBe('as it was');
  // Good settings with a price in the offers that this site refuses: the old offer must still leave the page.
  expect(await tell({ priceAtomic: '0' as never }).catch(() => 'not signed')).toBe('not signed');
  version += 1;
  const config = await sign('config', { v: 1, siteId, version, expiresAt: now() + 3600, resources: [] }, keys.site);
  expect((await fetch(`${url}/.axp/update`, { method: 'POST', body: JSON.stringify({ config, offers: 'a.b.c' }) })).status).toBe(400);
  expect(await env.DATA.get('shown')).toBe('{}');
  expect(await tell()).toBe(200);
}); // biome-ignore format: long lines

test('leaves alone what is not an ordinary page', async () => {
  const same = async (path: string, answer: typeof website, status: number, body: string) => {
    website = answer;
    const r = await get(path);
    expect([r.status, r.text]).toEqual([status, body]);
  };
  await same('/other', (res) => send(res, HTML), 200, HTML);
  await same('/prices', (res) => res.writeHead(404, { 'content-type': 'text/html' }).end(HTML), 404, HTML);
  await same('/prices', (res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"h1":1}'), 200, '{"h1":1}');
  website = (res) => send(res, HTML);
  expect((await (await fetch(`${url}/prices`, { method: 'POST', body: 'x' })).text()).includes('data-axp-offer')).toBe(false);
});

test('no offer: shown too long, only honoured, settings over, taken back, or our own list broken', async () => {
  const plain = async (what: string) => {
    // Cloudflare keeps a copy of what it read for up to a minute, so look under a fresh reading.
    await new Promise((r) => setTimeout(r, 20));
    expect((await get()).text, what).toBe(HTML);
  };
  const env = await worker.getWorker<{ DATA: { put(k: string, v: string): Promise<void> } }>('axp-paywall').getEnv();
  await tell({ showUntil: now() - 1 });
  await plain('shown too long');
  await tell({ showUntil: 0 });
  await plain('only honoured');
  await tell({}, true);
  await plain('taken back');
  await tell();
  expect((await get()).text).toContain('data-axp-offer');
  for (const broken of ['not json', '{"/prices":{"until":9999999999}}', '[]', 'null']) {
    await env.DATA.put('shown', broken);
    await plain(broken);
  }
  await env.DATA.put('shown', 'null');
  await tell({}, false, now() + 1);
  await new Promise((r) => setTimeout(r, 2100));
  await plain('settings over');
});

// The harness above sends a Worker's requests through Node, which follows redirects by itself. So this one runs without it.
test("the publisher's redirects reach the reader as they are, and the short line can be switched off", async () => {
  let asked = 0;
  website = (res) => {
    asked++;
    res.writeHead(302, { location: '/elsewhere', 'set-cookie': 'a=b' }).end();
  };
  const plain = await unstable_startWorker({
    config: join(import.meta.dirname, '../packages/paywall/wrangler.jsonc'),
    bindings: {
      AXP_ROOT_KEY: { type: 'plain_text', value: keys.root.x },
      SITE_ID: { type: 'plain_text', value: siteId },
      ORIGIN: { type: 'plain_text', value: origin },
      LOWEST_PRICE: { type: 'plain_text', value: '1' },
      PAY_TO: { type: 'plain_text', value: address() },
      OFFER_LINE: { type: 'plain_text', value: 'off' },
    },
    dev: { persist: false, watch: false, inspector: false, logLevel: 'none', server: { port: 0 } },
  });
  try {
    const r = await fetch(new URL('/prices', await plain.url), { redirect: 'manual' });
    expect([r.status, r.headers.get('location'), r.headers.get('set-cookie'), asked]).toEqual([302, '/elsewhere', 'a=b', 1]);
    expect(await tell({}, false, now() + 3600, (await plain.url).origin)).toBe(200);
    website = (res) => send(res, HTML);
    const text = await (await fetch(new URL('/prices', await plain.url))).text();
    expect([text.match(/data-axp-offer/g)?.length, text.includes('<section data-axp-offer')]).toEqual([1, true]);
    // Switched off means a site built with React, which deletes what we add inside its own part. So the box stays at the end there.
    website = (res) => send(res, '<body><div id="app"><main><article><h1>A</h1></article></main></div></body>');
    expect(await (await fetch(new URL('/prices', await plain.url))).text()).toMatch(
      /<\/main><\/div><section data-axp-offer.*<\/section><\/body>$/s,
    );
  } finally {
    await plain.dispose();
  }
}, 30_000);

type Harness = ReturnType<typeof createTestHarness>;
/** The Worker once more, with other settings. */
async function withWorker(
  vars: Record<string, string>,
  use: (at: string, h: Harness) => Promise<void>,
  secrets: Record<string, string> = {},
) {
  const configPath = join(import.meta.dirname, '../packages/paywall/wrangler.jsonc');
  const h = createTestHarness({
    workers: [{ configPath, vars: { AXP_ROOT_KEY: keys.root.x, SITE_ID: siteId, PAY_TO: address(), ORIGIN: origin, ...vars }, secrets }],
  });
  try {
    await use((await h.listen()).url.origin, h);
  } finally {
    await h.close();
  }
}

const LINK = `/.axp/o/abcdef123456/${'a'.repeat(20)}`;
test('an opened link: the site says who came, signed, and gives the answer without any rights on the site', async () => {
  let said = '';
  gateway = (res, body) => {
    if (body) said = body; // without one it is the question to the payment service
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'a=b', 'content-security-policy': 'x', location: '/' }).end('<h1>Answer</h1>');
  };
  const r = await get(`${LINK}/0a1b2c-2`, { 'user-agent': 'ChatGPT-User/1.0', 'cf-connecting-ip': '203.0.113.9', cookie: 'secret=1' });
  expect([r.status, r.text, r.headers.get('set-cookie'), r.headers.get('location')]).toEqual([200, '<h1>Answer</h1>', null, null]);
  expect(r.headers.get('content-security-policy')).toMatch(/default-src 'none'.*sandbox$/);
  expect([r.headers.get('cache-control'), r.headers.get('x-robots-tag'), r.headers.get('x-content-type-options')]).toEqual(['private, no-store', 'noindex, nofollow', 'nosniff']);
  const { receiptKey } = (await (await fetch(`${url}/.axp/key`)).json()) as { receiptKey: string };
  expect(await verify('visit', said, oneKey('receipts', 'visit', receiptKey), { siteId })).toMatchObject({
    offerId: 'abcdef123456', link: 'a'.repeat(20), again: { code: '0a1b2c', n: 2 }, address: '203.0.113.9', agent: 'ChatGPT-User/1.0',
  });
  // A name longer than any real one must not break the link.
  const long = await get(LINK, { 'user-agent': `ChatGPT-User/1.0 ${'x'.repeat(2000)}` });
  expect(long.text).toBe('<h1>Answer</h1>');
  // Only looking whether the address is there tells nobody and opens nothing.
  const before = said;
  const look = await fetch(`${url}${LINK}`, { method: 'HEAD' });
  expect([look.status, look.headers.get('content-type'), said === before]).toEqual([200, 'text/html; charset=utf-8', true]);
  expect(said + atob((said.split('.')[1] as string).replaceAll('-', '+').replaceAll('_', '/'))).not.toContain('secret');
}); // biome-ignore format: long lines
test('an answer of AXP is a page or a text, never a file under the name of the site', async () => {
  const answer = (type?: string) => {
    gateway = (res) => res.writeHead(200, type ? { 'content-type': type } : {}).end('MZ');
    return get(LINK).then((r) => [r.headers.get('content-type'), r.text === 'MZ']);
  };
  for (const type of ['text/html; charset=utf-7', 'Text/HTML']) expect(await answer(type)).toEqual(['text/html; charset=utf-8', true]);
  expect(await answer('text/plain; charset=utf-8')).toEqual(['text/plain; charset=utf-8', true]);
  for (const type of ['application/octet-stream', 'application/x-msdownload', 'image/svg+xml', 'text/htmlx', 'application/pdf', undefined])
    expect([type, ...(await answer(type))]).toEqual([type, 'text/html; charset=utf-8', false]);
});
test('a price is for what the publisher put on the page itself, whatever AXP says', async () => {
  const { DATA } = await worker.getWorker<{ DATA: { put(k: string, v: string, o?: object): Promise<void> } }>('axp-paywall').getEnv();
  gateway = (res) =>
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        kinds: [
          { x402Version: 2, scheme: 'exact', network: NETWORK, extra: { feePayer: address(), features: { smartWalletSupported: true } } },
        ],
      }),
    );
  const data = 'a,b';
  const mine = await sha256(data);
  await DATA.put(mine, data, { metadata: { type: 'text/csv' } });
  const unnamed = await sha256('no type');
  await DATA.put(unnamed, 'no type');
  const price = async (list: object) => {
    const [resourceId, openId, offerId] = [randomUUID(), randomUUID(), 'abcdef123456'];
    await DATA.put(
      'pages',
      JSON.stringify({ word: 'x', pages: Object.fromEntries(Object.entries(list).map(([k, v]) => [k === 'it' ? resourceId : k, v])) }),
    );
    expect(await tell({}, false, now() + 3600, url, resourceId)).toBe(200);
    const ask = await sign('ask', { v: 1, act: 'quote', siteId, openId, resourceId, offerId, iat: now(), exp: now() + 60 }, keys.gateway);
    const r = await fetch(`${url}/.axp/paid/${resourceId}/${offerId}/${openId}`, { headers: { 'x-axp-ask': ask } });
    return [r.status, ((await r.json()) as { state: string }).state];
  };
  expect(await price({ it: mine })).toEqual([402, 'quoted']);
  for (const list of [{}, { other: mine }, { it: 'shown' }, { it: 'pages' }, { it: unnamed }, { it: `sha256:${'b'.repeat(64)}` }])
    expect(await price(list)).toEqual([410, 'no_data']);
});
test('without a lowest price the site sells nothing, instead of selling for nothing, and says what is missing', async () => {
  for (const [vars, missing] of [
    [{ LOWEST_PRICE: '' }, 'LOWEST_PRICE'],
    [{ LOWEST_PRICE: '0' }, 'LOWEST_PRICE'],
    [{ LOWEST_PRICE: '1.5' }, 'LOWEST_PRICE'],
    [{ LOWEST_PRICE: '1', PAY_TO: '' }, 'PAY_TO'],
  ] as const)
    await withWorker(vars, async (at) => {
      expect(await tell({}, false, now() + 3600, at)).toBe(400);
      const r = await fetch(`${at}/.axp/key`);
      expect([r.status, await r.json()]).toEqual([503, expect.objectContaining({ code: 'not_set', missing, siteId, own: false })]);
      expect((await fetch(`${at}/prices`)).status).toBe(200); // and its pages are as they always were
    });
}, 60_000);
test('a raised or missing lowest price, or another root key: the old offer leaves the pages before AXP has said anything new', async () => {
  await tell();
  const { DATA } = await worker.getWorker<{ DATA: { get(k: string): Promise<string> } }>('axp-paywall').getEnv();
  const list = await DATA.get('shown');
  const other = (await newKey('root-2')).x; // changed after a break-in at AXP: what the old one vouched for goes at once
  for (const [vars, stands] of [[{ LOWEST_PRICE: '10000' }, true], [{ LOWEST_PRICE: '10001' }, false], [{ LOWEST_PRICE: '' }, false], [{ LOWEST_PRICE: '0' }, false], [{ LOWEST_PRICE: '1', PAY_TO: '' }, false], [{ LOWEST_PRICE: '1', AXP_ROOT_KEY: other }, false]] as const)
    await withWorker(vars, async (at, h) => {
      const env = await h.getWorker<{ DATA: { put(k: string, v: string): Promise<void> } }>('axp-paywall').getEnv();
      await env.DATA.put('shown', list);
      expect([vars, (await (await fetch(`${at}/prices`)).text()).includes('data-axp-offer')]).toEqual([vars, stands]);
    });
}, 60_000); // biome-ignore format: settings
test('whether a payment landed: the site asks its own Solana node, and without one believes AXP a few times a day', async () => {
  type SiteStub = { landed(tx: string): Promise<boolean>; quote(o: object): Promise<unknown> };
  const site = async (h: Harness) => {
    const { SITE } = await h.getWorker<{ SITE: { get(id: unknown): SiteStub; idFromName(n: string): unknown } }>('axp-paywall').getEnv();
    return SITE.get(SITE.idFromName('one'));
  };
  const ask = async (h: Harness, tx: string) => (await site(h)).landed(tx);
  const tx = '5'.repeat(88);
  let status: unknown;
  let asked = '';
  gateway = (res, body) => {
    asked = body;
    if (status === 'down') return void res.writeHead(500).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(body).id, result: { context: { slot: 1 }, value: [status] } }));
  };
  const node = `http://127.0.0.1:${((servers[1] as (typeof servers)[0]).address() as AddressInfo).port}/?key=secret`;
  await withWorker({ LOWEST_PRICE: '1' }, async (_, h) => {
    const good = { slot: 1, confirmations: null, err: null, confirmationStatus: 'finalized' };
    for (const [say, is] of [[good, true], [{ ...good, confirmationStatus: 'confirmed' }, true], [{ ...good, confirmationStatus: 'processed' }, false], [{ ...good, err: { InstructionError: [2, { Custom: 1 }] } }, false], [null, false]] as const) {
      status = say;
      expect([say, await ask(h, tx)]).toEqual([say, is]);
    }
    expect(asked).toContain(tx);
    status = 'down';
    expect(await ask(h, tx)).toBe(false); // no answer is no yes, and AXP is not believed instead
  }, { SOLANA_NODE: node });
  await withWorker({ LOWEST_PRICE: '1' }, async (_, h) => {
    const said: boolean[] = [];
    for (let i = 0; i < 12; i++) said.push(await ask(h, `${tx.slice(2)}${i + 10}`));
    expect(said.filter(Boolean).length).toBe(10);
    // Nobody could tell any more who paid, so nobody is asked to pay.
    expect(await (await site(h)).quote({ resourceId: randomUUID(), offerId: 'abcdef123456', openId: randomUUID() })).toBe('too_many_unclear');
  });
}, 60_000); // biome-ignore format: long lines
test('when AXP does not answer, an ordinary page that claims nothing about a payment', async () => {
  for (const broken of [(res: ServerResponse) => res.destroy(), (res: ServerResponse) => res.writeHead(500).end('x'), (res: ServerResponse) => res.writeHead(302, { location: 'https://evil.example' }).end()]) {
    gateway = broken;
    const r = await get(LINK);
    expect([r.status, r.text.includes('it is made at most once'), r.text.includes('Nothing was paid')]).toEqual([200, true, false]);
    // Assistants keep this page. So it names an address not opened yet, for the same link and, if we know it, the same open.
    for (const [path, next] of [[LINK, `${LINK}/try-1`], [`${LINK}/0a1b2c-2`, `${LINK}/0a1b2c-3`], [`${LINK}/try-5`, `${LINK}/try-6`], [`${LINK}/try-6`, undefined]] as const)
      expect(/href="https?:\/\/[^/"]+([^"]*)"/.exec((await get(path)).text)?.[1]).toBe(next);
  }
  expect((await get('/.axp/o/x')).text).toContain('This address is not complete');
  for (const shut of ['/.axp/', '/.axp/x', '/.AXP/paid', '/.axp']) expect((await get(shut)).status).toBe(404);
}); // biome-ignore format: long lines

test('new data: only whoever wrote the list can make the site tell AXP, and it says what AXP said', async () => {
  const { DATA } = await worker.getWorker<{ DATA: { put(k: string, v: string): Promise<void> } }>('axp-paywall').getEnv();
  const pages = { [randomUUID()]: `sha256:${'b'.repeat(64)}` };
  const list = JSON.stringify({ word: 'only the publisher knows this', pages });
  await DATA.put('pages', list);
  const heard: string[] = [];
  let answer: [number, object] = [200, { code: 'ok', unknown: ['x'] }];
  gateway = (res, body) => {
    heard.push(body);
    res.writeHead(answer[0], { 'content-type': 'application/json' }).end(JSON.stringify(answer[1]));
  };
  const tellIt = async (hash: string) => (await fetch(`${url}/.axp/data/${hash}`, { method: 'POST' })).json();
  expect(await tellIt(await sha256('a guess'))).toEqual({ code: 'not_yet' });
  expect(heard).toEqual([]);
  const right = await sha256(list);
  expect([await tellIt(right), await tellIt(right)]).toEqual([
    { code: 'told', unknown: ['x'], elsewhere: {} },
    { code: 'told', unknown: ['x'], elsewhere: {} },
  ]);
  expect(heard.length).toBe(2); // every time: what the site last heard may be older than what AXP was last told
  answer = [403, { code: 'refused' }];
  expect(await tellIt(right)).toEqual({ code: 'refused' });
  answer = [500, {}];
  expect(await tellIt(right)).toEqual({ code: 'try_again' });
  answer = [200, { code: 'ok', unknown: [], more: 'x'.repeat(2_100_000) }]; // more than any honest answer
  expect(await tellIt(right)).toEqual({ code: 'try_again' });
  for (const odd of ['%', '%E0%A4%A', 'x', `sha256:${'a'.repeat(63)}`])
    expect((await fetch(`${url}/.axp/data/${odd}`, { method: 'POST' })).status, odd).toBe(404);
});
test('says with every answer which wallet and lowest price its owner set, also when it refuses', async () => {
  const say = async (body: string) => (await fetch(`${url}/.axp/update`, { method: 'POST', body })).json();
  expect(await say('{}')).toEqual({ code: 'refused', siteId, payTo: expect.any(String), lowestPrice: '1', version: VERSION });
});

test('AXP is silent: the reader hears so after four and a half seconds, with a new address. Large data that has begun may take longer', async () => {
  gateway = () => {};
  const began = Date.now();
  const late = await get(LINK);
  expect(Date.now() - began).toBeLessThan(4_900); // so late the assistant is gone
  expect(late.status).toBe(200);
  expect(late.text).toContain('If a payment had begun, it is made at most once.');
  expect(late.text).toContain(`${LINK}/try-1`);
  gateway = (res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).write('<p>first ');
    setTimeout(() => res.end('last</p>'), 5_100);
  };
  expect((await get(LINK)).text).toBe('<p>first last</p>');
}, 20_000);

test('the short route at the real Worker: the price beside the visit, and what comes back is taken only if it fits', async () => {
  const { DATA } = await worker.getWorker<{ DATA: { put(k: string, v: string, o?: object): Promise<void> } }>('axp-paywall').getEnv();
  const put = async (data: string, type: string) => {
    const hash = await sha256(data);
    await DATA.put(hash, data, { metadata: { type } });
    const resourceId = randomUUID();
    await DATA.put('pages', JSON.stringify({ word: 'x', pages: { [resourceId]: hash } }));
    expect(await tell({}, false, now() + 3600, url, resourceId)).toBe(200);
    return resourceId;
  };
  let heard: { price?: string; began?: string; visit: string } | undefined;
  let answer: (res: ServerResponse) => void = (res) => void send(res, '<p>AXP</p>');
  gateway = (res, body, headers) => {
    if (!body.startsWith('ey')) // the payment service, asked what it supports
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK, extra: { feePayer: address(), features: { smartWalletSupported: true } } }] }));
    heard = { visit: body, ...(headers['x-axp-price'] && { price: String(headers['x-axp-price']) }), ...(headers['x-axp-began'] && { began: String(headers['x-axp-began']) }) };
    answer(res);
  };
  const { receiptKey } = (await (await fetch(`${url}/.axp/key`)).json()) as { receiptKey: string };
  const link = async () => `/.axp/o/abcdef123456/${await newLink(Uint8Array.from(atob(`${'a'.repeat(43)}=`), (c) => c.charCodeAt(0)), 'abcdef123456', Date.now())}`;
  const ChatGPT = { 'user-agent': 'ChatGPT-User/1.0' };
  const resourceId = await put('a,b', 'text/csv');
  const l = await link();
  expect((await get(l, ChatGPT)).text).toBe('<p>AXP</p>'); // an AXP that answers with a page as before
  const said = await verify('price', heard?.price as string, oneKey('receipts', 'price', receiptKey), { siteId, visit: await sha256(heard?.visit as string) });
  expect(said).toMatchObject({ resourceId, offerId: 'abcdef123456', quote: { amount: '10000' } });
  expect(Math.abs(Date.now() - Number(heard?.began))).toBeLessThan(5_000);
  // The same link again, somebody else, a later address, and a link that nobody made: no price.
  for (const [path, agent] of [[l, ChatGPT], [await link(), {}], [`${await link()}/try-1`, ChatGPT], [LINK, ChatGPT]] as const) {
    await get(path, agent);
    expect(heard?.price).toBeUndefined();
  }
  // A payment for something else, or one without a price: never a page with data, and no error either.
  const wrong = { openId: randomUUID(), ask: 'a.b.c', wire: 'AAAA', title: 'P', advertiserName: 'Acme', landingUrl: null, disclosure: 'd', receipt: 'https://axp.example/r/1' };
  const pays = (p: object) => (res: ServerResponse) => void res.writeHead(200, { 'content-type': 'application/vnd.axp.payment+json' }).end(JSON.stringify(p));
  answer = pays(wrong);
  const confirming = await get(await link(), ChatGPT);
  expect([confirming.status, confirming.text.includes('The payment is being confirmed'), confirming.headers.get('content-security-policy')]).toEqual([200, true, expect.stringMatching(/sandbox$/)]);
  expect(confirming.text).toMatch(/\/\.axp\/o\/abcdef123456\/[a-z2-7]{20}\/[0-9a-f]{6}-1/);
  expect((await get(await link())).text).toContain('The sponsor service did not answer'); // this visitor brought no price
  for (const p of [{ ...wrong, landingUrl: 'javascript:alert(1)' }, { ...wrong, receipt: 'https://x"><script>' }, { ...wrong, wire: 'A'.repeat(5_000) }, 'x'.repeat(50_000)]) {
    answer = pays(p as object);
    const r = await get(await link(), ChatGPT);
    expect([r.status, r.text.includes('<script'), r.text.includes('did not answer')]).toEqual([200, false, true]);
  }
  answer = pays({ ...wrong, title: '<script>1', advertiserName: 'Acme' });
  expect((await get(await link(), ChatGPT)).text).toContain('&lt;script&gt;1');
  // Data that can't stand on a page.
  answer = (res) => void send(res, '<p>AXP</p>');
  await put(`a,${'b'.repeat(1_000_001)}`, 'text/csv');
  await get(await link(), ChatGPT);
  expect(heard?.price).toBeUndefined();
}, 60_000); // biome-ignore format: long lines

test('an opened link asks the payment service at once, and once for everybody, so that AXP need not wait for it', async () => {
  let asked = 0;
  gateway = (res, body) => {
    if (body) return void send(res, '<p>AXP</p>');
    asked++;
    const extra = { feePayer: address(), features: { smartWalletSupported: true } };
    setTimeout(() => res.end(JSON.stringify({ kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK, extra }] })), 300);
  };
  const there = `http://127.0.0.1:${((servers[1] as (typeof servers)[0]).address() as AddressInfo).port}`;
  await withWorker({ LOWEST_PRICE: '1', AXP_URL: there, FACILITATOR_URL: there }, async (at) => {
    const open = async () => (await fetch(`${at}${LINK}`)).text();
    expect(await Promise.all([open(), open(), open()])).toEqual(Array(3).fill('<p>AXP</p>'));
    await new Promise((r) => setTimeout(r, 600));
    expect([await open(), asked]).toEqual(['<p>AXP</p>', 1]);
  });
}, 60_000);

test('ChatGPT reads the page with the offer: what the price needs is asked for then, once, and the yes finds it there', async () => {
  let asked = 0;
  let silent = false;
  let heard: IncomingHttpHeaders = {};
  gateway = (res, body, headers) => {
    if (body.startsWith('ey')) {
      heard = headers;
      return void send(res, '<p>AXP</p>');
    }
    asked++;
    if (silent) return;
    const extra = { feePayer: address(), features: { smartWalletSupported: true } };
    // Slower than a visit waits for its price: without the time in between there would be none.
    setTimeout(() => res.end(JSON.stringify({ kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK, extra }] })), 1_200);
  };
  const there = `http://127.0.0.1:${((servers[1] as (typeof servers)[0]).address() as AddressInfo).port}`;
  await withWorker({ LOWEST_PRICE: '1', AXP_URL: there, FACILITATOR_URL: there }, async (at, h) => {
    const { DATA } = await h.getWorker<{ DATA: { put(k: string, v: string, o?: object): Promise<void> } }>('axp-paywall').getEnv();
    const [hash, resourceId] = [await sha256('a,b'), randomUUID()];
    await DATA.put(hash, 'a,b', { metadata: { type: 'text/csv' } });
    await DATA.put('pages', JSON.stringify({ word: 'x', pages: { [resourceId]: hash } }));
    expect(await tell({}, false, now() + 3600, at, resourceId)).toBe(200);
    const ChatGPT = { headers: { 'user-agent': 'ChatGPT-User/1.0' } };
    const read = async (init = {}) => (await fetch(`${at}/prices`, init)).text();
    expect(await read()).toContain('Acme'); // a person, or any other program
    await new Promise((r) => setTimeout(r, 300));
    expect(asked).toBe(0);
    const began = Date.now();
    const html = await read(ChatGPT);
    expect(Date.now() - began).toBeLessThan(900); // the page doesn't wait for it
    await Promise.all([read(ChatGPT), read(ChatGPT)]);
    await new Promise((r) => setTimeout(r, 1_600));
    expect(asked).toBe(1);
    const link = /\/\.axp\/o\/abcdef123456\/[a-z2-7]{20}/.exec(html)?.[0];
    expect(await (await fetch(`${at}${link}`, ChatGPT)).text()).toBe('<p>AXP</p>');
    expect(heard['x-axp-price']).toBeTruthy();
    // Cloudflare forgets the object while the person reads. What it learned is still there, though the payment service is silent now.
    const before = asked;
    await new Promise((r) => setTimeout(r, 13_000));
    silent = true;
    heard = {};
    const next = /\/\.axp\/o\/abcdef123456\/[a-z2-7]{20}/.exec(await read())?.[0];
    await (await fetch(`${at}${next}`, ChatGPT)).text();
    expect([!!heard['x-axp-price'], asked - before]).toEqual([true, 0]);
  });
}, 60_000);

test('however often somebody who calls themselves ChatGPT reads a page, the object is called once a minute for it', async () => {
  const { offerFor } = (await import(['../packages/paywall/src', 'page.ts'].join('/'))) as { offerFor: (...x: unknown[]) => Promise<object | undefined> };
  const about = { asset: TEST_USDC, network: NETWORK, advertiserName: 'Acme', line: 'A fact.', linkKey: 'a'.repeat(43), priceAtomic: '10000', offerId: 'abcdef123456', title: 'T', until: now() + 600 };
  const [one, two] = [randomUUID(), randomUUID()];
  const env = { LOWEST_PRICE: '1', PAY_TO: address(), DATA: { get: async () => ({ '/one': { ...about, resourceId: one }, '/two': { ...about, resourceId: two } }) } };
  const called: string[] = [];
  const read = (path: string) => offerFor(new Request(`https://shop.example${path}`, { headers: { 'user-agent': 'ChatGPT-User/1.0' } }), env, undefined, (id: string) => void called.push(id));
  for (const path of ['/one', '/one', '/two', '/one', '/none']) expect(!!(await read(path))).toBe(path !== '/none');
  expect(called).toEqual([one, two]);
  vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });
  await read('/one');
  vi.useRealTimers();
  expect(called).toEqual([one, two, one]);
}); // biome-ignore format: long lines

test('what the payment service said is kept for an object that was forgotten: five minutes, for that service only, and never a "no"', async () => {
  let asked = 0;
  let good = true;
  gateway = (res) => {
    asked++;
    const extra = { feePayer: address(), features: { smartWalletSupported: good } };
    res.end(JSON.stringify({ kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK, extra }] }));
  };
  const there = `http://127.0.0.1:${((servers[1] as (typeof servers)[0]).address() as AddressInfo).port}`;
  let kept: Remembered | undefined;
  const memory = {
    get: () => kept,
    put: (r: Remembered) => {
      kept = r;
    },
  };
  good = false;
  await expect(facilitator(there, memory).feePayer()).rejects.toThrow('vaults');
  expect(kept).toBeUndefined();
  good = true;
  const payer = await facilitator(there, memory).feePayer();
  expect([await facilitator(there, memory).feePayer(), asked]).toEqual([payer, 2]); // a new object each time
  expect([(await facilitator(`${there}/other`, memory).feePayer()) === payer, asked]).toEqual([false, 3]);
  kept = { ...(kept as Remembered), url: there, at: Date.now() - 5 * 60_000 - 1 };
  await facilitator(there, memory).feePayer();
  expect(asked).toBe(4);
});

test('a payment service in trouble is not asked for every link that somebody opens', async () => {
  let asked = 0;
  gateway = (res, body) => {
    if (body) return void send(res, '<p>AXP</p>');
    asked++;
    res.writeHead(500).end();
  };
  const there = `http://127.0.0.1:${((servers[1] as (typeof servers)[0]).address() as AddressInfo).port}`;
  await withWorker({ LOWEST_PRICE: '1', AXP_URL: there, FACILITATOR_URL: there }, async (at) => {
    for (let i = 0; i < 4; i++) {
      expect(await (await fetch(`${at}${LINK}`)).text()).toBe('<p>AXP</p>');
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(asked).toBe(1);
  });
}, 60_000);

test('nothing was ever put in: "tell AXP" says that it is not there yet, and does not fail', async () => {
  await withWorker({ LOWEST_PRICE: '1' }, async (at, h) => {
    const { DATA } = await h.getWorker<{ DATA: { put(k: string, v: string): Promise<void> } }>('axp-paywall').getEnv();
    for (const value of [undefined, '']) {
      if (value !== undefined) await DATA.put('pages', value);
      expect(await (await fetch(`${at}/.axp/data/sha256:${'0'.repeat(64)}`, { method: 'POST' })).json()).toEqual({ code: 'not_yet' });
    }
  });
});
