import {
  ANSWER_HEADERS,
  esc,
  type FrontPages,
  frontHtml,
  frontInstalled,
  frontList,
  frontNone,
  INSTALLED_POLICY,
  keptFrontPages,
} from '@axp/core';
import { PASSKEYS } from './data-page.ts';
import { FRESH, inTime, offerFor, type Soon, why } from './page.ts';

// This Worker as the whole server of an address: there is no other website behind it, so nothing is ever passed on.
/** Where the publisher keeps what stands on its pages. AXP never writes it. Not a fingerprint, so it can never be sold as data. */
export const FRONT = 'front';
/** What is for sale, as the publisher's command writes it. With the data page, `Site` keeps that list itself and this one is deleted. */
export const PAGES = 'pages';
/** The same for every visitor, so it may stay in memory. When the storage fails or its free day is used up, the last one goes on. */
let kept: { at: number; pages: FrontPages } | undefined;
async function pagesNow(env: Pick<Env, 'DATA'>): Promise<FrontPages> {
  if (kept && Date.now() - kept.at < FRESH) return kept.pages;
  try {
    const read = env.DATA.get(FRONT, { type: 'json', cacheTtl: 60 });
    const pages = keptFrontPages.parse((await (kept ? inTime(read) : read)) ?? {}); // nobody waits long for news of a page we already have
    kept = { at: Date.now(), pages };
  } catch (error) {
    why('front', error);
    if (!kept) throw error;
    kept.at = Date.now() - FRESH + 10_000; // and it is asked again in ten seconds, not by every visitor
  }
  return kept.pages;
}

const LOCAL = /^(localhost|127\.0\.0\.1)$/;
/**
 * What we are at this address. OWN_ADDRESS names the one host where we are everything. At any other we stand in front of somebody's page and
 * pass on what is not ours: an old route to this Worker may still be there, and must not turn the company's pages into our "no page here".
 * workers.dev is kept for the data page (data-page.ts), which answers before this is asked, and only at its one exact address.
 */
export function placeOf(url: URL, own: string): 'whole' | 'front' | 'shut' {
  if (!own) return 'front';
  const host = url.hostname.replace(/\.$/, ''); // "name.example." is the same host
  if (host === own || LOCAL.test(host)) return 'whole';
  return /(^|\.)workers\.dev$/i.test(host) ? 'shut' : 'front';
}
/** Every address we write begins with https. We don't send readers there ourselves: should this ever see "http" by mistake, that would be a circle. */
const originOf = (url: URL, own: string) => (LOCAL.test(url.hostname) ? url.origin : `https://${own}`);

// Made new for each view, because the offer's link is. Search engines may keep the page itself.
const { 'x-robots-tag': _, ...HEADERS } = ANSWER_HEADERS;
const send = (request: Request, body: string, type = 'text/html', status = 200, more = {}) =>
  new Response(request.method === 'HEAD' ? null : body, {
    status,
    headers: { ...HEADERS, 'content-type': `${type}; charset=utf-8`, ...more },
  });

/** The same page under another spelling: a "/" at the end, or %c3 for %C3. */
function written(pathname: string, pages: FrontPages): string | undefined {
  try {
    let path = encodeURI(decodeURI(pathname));
    let end = path.length;
    while (end > 1 && path[end - 1] === '/') end--; // no pattern here: with thousands of "/" it takes longer than a free Worker has
    path = path.slice(0, end);
    return [path, `${path}/`].find((p) => Object.hasOwn(pages, p));
  } catch {
    return undefined;
  }
}

export async function ownAddress(request: Request, env: Env, soon?: Soon): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  const url = new URL(request.url);
  const origin = originOf(url, env.OWN_ADDRESS);
  // Cloudflare tells search and AI services which addresses it has seen here (its setting "Share site and page insights", on by default). Offer
  // links are made for one reader. It leaves out what a rule for its own checker by name forbids, so this rule must not say "*".
  if (url.pathname === '/robots.txt')
    return send(
      request,
      `User-agent: *\nAllow: /\n\nUser-agent: Cloudflare-Verifier\nDisallow: /.axp/\n\nSitemap: ${origin}/sitemap.xml\n`,
      'text/plain',
    );
  let pages: FrontPages;
  try {
    pages = await pagesNow(env);
  } catch {
    // Not a 200: search engines would keep these words in place of the page.
    return send(request, frontNone('This page did not load', 'Open the same address again in a minute.'), 'text/html', 503, { 'retry-after': '60' });
  }
  if (url.pathname === '/sitemap.xml') {
    const urls = Object.keys(pages).map((path) => `<url><loc>${esc(origin + path)}</loc></url>`);
    return send(request, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`, 'application/xml');
  }
  const page = Object.hasOwn(pages, url.pathname) ? pages[url.pathname] : undefined;
  if (page) {
    // A failed offer never keeps the page from anybody.
    const offer = request.method === 'GET' ? await offerFor(request, env, { origin, id: page.id }, soon).catch((error) => why('offer', error)) : undefined;
    return send(request, frontHtml(page, offer || undefined));
  }
  const same = written(url.pathname, pages);
  if (same) return new Response(null, { status: 308, headers: { location: `${same}${url.search}` } });
  if (url.pathname === '/' && Object.keys(pages).length) return send(request, frontList(url.hostname, pages));
  // Whoever comes from the Install button sees at Cloudflare what stands here, and has to find the way back.
  if (url.pathname === '/' && String(env.DATA_PAGE_LOGIN) === PASSKEYS)
    return send(request, frontInstalled(), 'text/html', 200, { 'content-security-policy': INSTALLED_POLICY, 'x-robots-tag': 'noindex' });
  return send(request, frontNone(), 'text/html', 404);
} // biome-ignore format: long lines
