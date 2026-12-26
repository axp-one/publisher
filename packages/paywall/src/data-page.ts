import { ANSWER_STYLE_HASH } from '@axp/core';
import type { Desk } from './desk.ts';
import { SCREEN_CSS, SCREEN_JS } from './screen.gen.ts';
import { LIMITS } from './workbench.ts';

// The door of the data page. Cloudflare Access has signed the person in before we run, and we look again.
// Whatever fails gets the same "not found", so that nobody learns which of the locks held.
export const LOCAL = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const EMAIL = /^[\x21-\x7e]+@[\x21-\x7e]+$/; // plain letters only: others can turn into these when they are made small
/** The people whom the publisher wrote down, one address after the other with commas, spaces or new lines between them. */
const people = (env: Env) =>
  String((env as { DATA_PAGE_PEOPLE?: string }).DATA_PAGE_PEOPLE ?? '')
    .split(/[\s,;]+/)
    .filter((x) => EMAIL.test(x))
    .map((x) => x.toLowerCase());

/** Written in DATA_PAGE_LOGIN where the data page is a Worker of its own with passkeys (data.ts). Then it never answers here. */
export const PASSKEYS = 'passkeys';

/** Is this the one address of the data page? A preview version has another one, also under workers.dev. */
export const isDataPage = (url: URL, env: Pick<Env, 'DATA_PAGE_ADDRESS'>) => !!env.DATA_PAGE_ADDRESS && url.host === env.DATA_PAGE_ADDRESS;

/** Who is this, or null. */
async function person(url: URL, env: Env, access: ExecutionContext['access']): Promise<string | null> {
  if (url.protocol !== 'https:' && !LOCAL.test(url.host)) return null;
  // Without an address of its own the publisher's pages come from their own website, and there is nothing to write here.
  if (!env.OWN_ADDRESS || env.OWN_ADDRESS === url.host) return null;
  if (!env.DATA_PAGE_LOGIN || env.DATA_PAGE_LOGIN === PASSKEYS || access?.aud !== env.DATA_PAGE_LOGIN) return null;
  const email = (await access.getIdentity())?.email?.trim();
  // Access tells us which application let them in, but not by which of its rules. So we have a list of our own.
  return email && EMAIL.test(email) && people(env).includes(email.toLowerCase()) ? email.toLowerCase() : null;
}

export const HEADERS = {
  'cache-control': 'private, no-store',
  // The one style that is not from our own file is the published page's, for the preview.
  'content-security-policy': `default-src 'none'; script-src 'self'; style-src 'self' '${ANSWER_STYLE_HASH}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex, nofollow',
};
const shell = (login: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Data page</title><link rel="stylesheet" href="/app.css"><script type="module" src="/app.js"></script></head><body data-login="${login}"><main id="app"><p>Loading…</p></main><noscript>This page needs JavaScript.</noscript></body></html>`;
const FILES: Record<string, [string, (login: string) => string]> = {
  '/': ['text/html', shell],
  '/app.js': ['text/javascript', () => SCREEN_JS],
  '/app.css': ['text/css', () => SCREEN_CSS],
};
/** The page itself. It holds nothing of the publisher's. */
export function file(pathname: string, login = ''): Response | null {
  const f = Object.hasOwn(FILES, pathname) ? FILES[pathname] : undefined;
  return f ? new Response(f[1](login), { headers: { ...HEADERS, 'content-type': `${f[0]}; charset=utf-8` } }) : null;
}
export const nothing = () => Response.json({ code: 'unknown' }, { status: 404, headers: { 'cache-control': 'private, no-store' } });
export const answer = (text: string) => new Response(text, { headers: { ...HEADERS, 'content-type': 'application/json' } });
/** Did our own page ask this? For a browser all Workers of an account are one site, so "same site" is not enough. Also for what only reads. */
export const fromOurPage = (request: Request, url: URL) =>
  request.method === 'POST' && request.headers.get('origin') === url.origin && request.headers.get('x-axp-desk') === '1';
/** Never what went wrong: that could be a piece of somebody's file. */
export const failed = () => {
  console.error(JSON.stringify({ at: 'paywall', what: 'data page failed' }));
  return nothing();
};

/** A question of somebody who is in. */
export async function asked(
  request: Request,
  url: URL,
  who: string,
  desk: Pick<Desk, 'ask' | 'upload'>,
  settings: () => object,
): Promise<Response> {
  const what = url.pathname.slice('/api/'.length);
  if (what === 'settings') return answer(JSON.stringify({ code: 'ok', who, ...settings() }));
  const size = Number(request.headers.get('content-length') ?? Number.NaN);
  if (!(size <= (what === 'upload' ? LIMITS.file : 1_000_000)))
    return answer(JSON.stringify({ code: what === 'upload' ? 'file_size' : 'too_large' }));
  // Nothing is read here: this part has 10 ms of computing time on the free plan.
  if (what !== 'upload') return answer(await desk.ask(who, what, await request.text()));
  // In a header and not in the address, because addresses land in logs.
  const about = JSON.parse(decodeURIComponent(request.headers.get('x-axp-file') ?? '')) as unknown;
  return answer(await desk.upload(who, about, new Uint8Array(await request.arrayBuffer())));
}

export async function dataPage(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  try {
    const url = new URL(request.url);
    const who = await person(url, env, ctx.access);
    if (!who) return nothing();
    if (request.method === 'GET') return file(url.pathname) ?? nothing();
    if (!url.pathname.startsWith('/api/') || !fromOurPage(request, url)) return nothing();
    return await asked(request, url, who, env.DESK.get(env.DESK.idFromName('one')), () => ({
      people: people(env),
      siteId: env.SITE_ID,
      payTo: env.PAY_TO,
      lowestPrice: String(env.LOWEST_PRICE),
      address: env.OWN_ADDRESS,
    }));
  } catch {
    return failed();
  }
}
