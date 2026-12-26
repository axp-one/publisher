import {
  ANSWER_HEADERS,
  BEGAN,
  codeOf,
  comeBack,
  confirmingAnswer,
  esc,
  type Message,
  newLink,
  offerBox,
  offerLine,
  openingPath,
  PAYMENT_TYPE,
  PRICE,
  paidUrl,
  payment,
  readOpening,
  solanaAddress,
} from '@axp/core';
import { readCapped } from '@axp/solana';
import type { Beside } from './beside.ts';
import type { Shown } from './shelf.ts';

/** Where Site leaves the list of offers for the page views. Not a fingerprint, so it can never be sold as data. */
export const SHOWN = 'shown';
export const why = (what: string, error: unknown) =>
  console.error(JSON.stringify({ at: 'paywall', what, why: (error as Error).message.slice(0, 200) }));

/** What the publisher still has to set. Without a lowest price everything could be had for nothing. */
export const missing = (env: Env) =>
  !solanaAddress.safeParse(env.PAY_TO).success ? 'PAY_TO' : /^[1-9][0-9]{0,17}$/.test(String(env.LOWEST_PRICE)) ? '' : 'LOWEST_PRICE';

const fromOrigin = (request: Request, env: Env) => {
  const { pathname, search } = new URL(request.url);
  // Redirects are not followed: a request that came in from a reader carries that setting by itself.
  return fetch(env.ORIGIN ? new Request(`${env.ORIGIN}${pathname}${search}`, request) : request);
};

/** The publisher's own page, with the offer added if there is one. If anything of ours fails, the page comes as it always did. */
export async function page(request: Request, env: Env, soon?: Soon): Promise<Response> {
  const offer = request.method === 'GET' ? await offerFor(request, env, undefined, soon).catch((error) => why('offer', error)) : undefined;
  if (!offer) return fromOrigin(request, env);
  // The page changes with every view, so an answer of "you already have it" would leave an old link in it.
  const fresh = new Request(request);
  for (const h of ['if-none-match', 'if-modified-since']) fresh.headers.delete(h);
  const r = await fromOrigin(fresh, env);
  if (r.status !== 200 || !/^text\/html\b/i.test(r.headers.get('content-type') ?? '')) return r;
  if (!/^(gzip|br|identity)?$/i.test(r.headers.get('content-encoding') ?? '')) return r; // packed in a way Cloudflare does not open for us
  try {
    return withOffer(r, offer, env);
  } catch (error) {
    why('page', error); // for example a letter set that HTMLRewriter does not know
    return r;
  }
}
/** Next.js, Gatsby and Nuxt say so in the page, before its main part. For any other the publisher sets OFFER_LINE to "off". */
const REBUILT = 'script[src*="/_next/"], link[href*="/_next/"], #__next, #___gatsby, #__nuxt, [data-reactroot]';
function withOffer(r: Response, offer: { line: string; box: string }, env: Env): Response {
  const headers = new Headers(r.headers);
  const stale = [
    'etag',
    'last-modified',
    'content-length',
    'expires',
    'age',
    'cdn-cache-control',
    'cloudflare-cdn-cache-control',
    'surrogate-control',
  ];
  for (const h of stale) headers.delete(h);
  headers.set('cache-control', 'private, no-store');
  // On sites built with React the publisher puts the line in themselves: React takes out what it does not know.
  let [line, box] = [(env.OFFER_LINE as string) === 'off' ? '' : offer.line, offer.box];
  const add = (put: (html: string, o: { html: true }) => unknown, html: string) => html && put(html, { html: true });
  let unseen = 0; // inside a <template>, which nobody sees
  // The box goes to the end of the article that holds the main heading, or else of the first one after it, or else of <main>, or else of the page. So it belongs to
  // the page's own text.
  // Not where scripts build the page once more in the browser: they delete the box anywhere but at the end of the page [tested with Next.js].
  let rebuilt = !line;
  const articles: { ours: boolean }[] = []; // the open ones, the innermost last
  let [heading, chosen] = [false, false];
  let apart = 0; // inside something that is not the page's own text
  const boxBefore = (end: EndTag) => {
    add((html, o) => end.before(html, o), box);
    box = '';
  };
  const boxInside = (end: EndTag) => void (rebuilt || boxBefore(end));
  const skip = (e: Element) => unseen > 0 || e.hasAttribute('hidden');
  // It throws at once, before it touches the page, when it does not know the letter set. So it gets the answer itself and not a copy.
  const changed = new HTMLRewriter()
    .on('template', {
      element(t) {
        unseen++;
        t.onEndTag(() => void unseen--);
      },
    })
    .on(REBUILT, {
      element() {
        rebuilt = true;
      },
    })
    .on('aside, nav, article[hidden], main[hidden]', {
      element(e) {
        apart++;
        e.onEndTag(() => void apart--);
      },
    })
    .on('article', {
      element(article) {
        if (skip(article)) return;
        const mine = { ours: heading && !chosen && !apart };
        chosen ||= mine.ours;
        articles.push(mine);
        article.onEndTag((end) => {
          articles.splice(articles.indexOf(mine), 1); // also called for one that is never closed, when what stands around it closes
          if (mine.ours) boxInside(end);
        });
      },
    })
    .on('main', {
      element(main) {
        if (!skip(main)) main.onEndTag(boxInside);
      },
    })
    .on('h1', {
      element(h1) {
        if (unseen) return;
        const around = articles.at(-1);
        if (around && !heading) chosen = around.ours = true;
        heading = true;
        const text = line;
        line = '';
        h1.onEndTag((end) => void add((html, o) => end.after(html, o), text));
      },
    })
    .on('body', {
      element(body) {
        body.onEndTag(boxBefore);
      },
    })
    .onDocument({ end: (end) => void add((html, o) => end.append(html, o), box) }) // a page that never closes its body
    .transform(r);
  return new Response(changed.body, { status: 200, headers });
}
/** A page view waits for us no longer than this. Most requests are for pages and pictures that have no offer at all. */
const PATIENCE = 300;
/**
 * An assistant that opened a link has its answer after this.
 */
const ANSWER_WITHIN = 4_300;
export function inTime<T>(work: Promise<T>, patience = PATIENCE): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new Error('no answer in time')), patience);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
/** How long this Worker keeps in memory what is the same for every visitor. */
export const FRESH = 60_000;
/** The same for every visitor. Kept for a minute on an address of its own, so that page views don't use up the storage's free day: a paid open needs it too. */
let kept: { at: number; shown: Shown } | undefined;
async function shownNow(env: Env, keep: boolean): Promise<Shown | null> {
  if (keep && kept && Date.now() - kept.at < FRESH) return kept.shown;
  const shown = await inTime(env.DATA.get<Shown>(SHOWN, { type: 'json', cacheTtl: 60 }));
  if (keep) kept = { at: Date.now(), shown: shown ?? {} };
  return shown;
}
/** Makes a price for this page quicker, while ChatGPT's person reads about the offer. */
export type Soon = (resourceId: string) => void;
const readied = new Map<string, number>();
/** Once a minute for each page: anybody can call themselves ChatGPT, and each time costs the publisher a call to an object. */
function makeReady(resourceId: string, soon?: Soon) {
  const now = Date.now();
  if (!soon || now - (readied.get(resourceId) ?? 0) < FRESH) return;
  readied.set(resourceId, now); // only pages that are on offer here come this far
  soon(resourceId);
}
/** `own`, on an address of its own: how the page writes its address in the link, and the number its owner gave this page. So AXP can't put the offer for one page on another. */
export async function offerFor(
  request: Request,
  env: Env,
  own?: { origin: string; id: string },
  soon?: Soon,
): Promise<{ line: string; box: string } | undefined> {
  const url = new URL(request.url);
  const shown = await shownNow(env, !!own);
  if (!shown || !Object.hasOwn(shown, url.pathname)) return;
  const o = shown[url.pathname] as Shown[string];
  if (Date.now() / 1000 >= o.until || (own && o.resourceId !== own.id)) return;
  // The settings may have changed since AXP sent this offer. One that nobody can open doesn't stand here.
  if (missing(env) || BigInt(o.priceAtomic) < BigInt(env.LOWEST_PRICE) || o.root !== env.AXP_ROOT_KEY) return;
  const key = Uint8Array.from(atob(o.linkKey.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  const link = await newLink(key, o.offerId);
  const about = {
    ...o, amount: BigInt(o.priceAtomic), host: url.host, address: `${own?.origin ?? url.origin}/.axp/o/${openingPath({ offer: o.offerId, link, again: null })}`,
  }; // biome-ignore format: one offer
  if (/\bChatGPT-User\/\d/.test(request.headers.get('user-agent') ?? '')) makeReady(o.resourceId, soon);
  return { line: offerLine(about), box: offerBox(about) };
}

/** `at`: where to try again. */
export const sorry = (text: string, at?: string | null) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Not available right now</title></head><body><h1>Not available right now</h1><p>${esc(text)}</p>${at ? `<p>Try again in a minute, at this address: <a rel="nofollow" href="${esc(at)}">${esc(at)}</a></p>` : ''}</body></html>`,
    { headers: { ...ANSWER_HEADERS, 'content-type': 'text/html; charset=utf-8' } },
  );

/**
 * Somebody opened an offer link. AXP writes the answer; we say who asked, and sign it. The answer runs under our name but not with our
 * rights: our own headers, no scripts, no access to the site's cookies. Always 200.
 */
export async function answerLink(
  request: Request,
  env: Env,
  sign: (
    o: Pick<Message<'visit'>, 'offerId' | 'link' | 'again' | 'address' | 'agent'>,
  ) => Promise<{ visit: string; beside?: Beside | undefined }>,
  /** Goes on while the answer is sent, and stops with it when the reader hangs up. */
  meanwhile: (work: Promise<unknown>) => void,
): Promise<Response> {
  const began = Date.now();
  const { origin, host, pathname } = new URL(request.url);
  const o = readOpening(pathname.slice('/.axp/o/'.length));
  if (!o) return sorry('This address is not complete. Opening it does not pay for anything.');
  // AXP answers in three seconds, or in four when the data is nearly there, counted from when the visit came here. We speak before an assistant gives up. Large data may take longer to come.
  const late = new AbortController();
  const starts = setTimeout(() => late.abort(), 4_500);
  try {
    const { visit, beside } = await sign({
      offerId: o.offer,
      link: o.link,
      again: o.again,
      address: (request.headers.get('cf-connecting-ip') ?? '').slice(0, 45),
      agent: (request.headers.get('user-agent') ?? '').slice(0, 400),
    });
    // The object that will take the payment gets ready while AXP signs. If that fails, it does all of it later.
    if (beside)
      meanwhile(
        (async () => env.PAID.get(env.PAID.idFromName(beside.openId)).soon(beside.quoted.contentHash))().catch((error) =>
          why('not made ready', error),
        ),
      );
    const signal = AbortSignal.any([late.signal, AbortSignal.timeout(25_000)]);
    const headers = { [BEGAN]: String(began), ...(beside && { [PRICE]: beside.jws }) };
    const answer = fetch(`${env.AXP_URL}/v1/visit`, { method: 'POST', body: visit, headers, redirect: 'manual', signal });
    const r = await answer.finally(() => clearTimeout(starts));
    if (r.status !== 200) throw new Error(`AXP answered ${r.status}`);
    // The signed payment in place of a page: only for the price that we have just sent. The object of this open takes it, and writes the page once it is paid.
    if (beside && r.headers.get('content-type') === PAYMENT_TYPE) {
      const p = payment.parse(JSON.parse(new TextDecoder().decode(await readCapped(r, 40_000))));
      const until = began + ANSWER_WITHIN;
      const { jws, ...taking } = beside;
      const paid = env.PAID.get(env.PAID.idFromName(taking.openId));
      const taken = paid.take(paidUrl(host, taking), taking, p, until);
      const written = await inTime(taken, Math.max(until - Date.now(), 0) + 100) // the object watches the time itself; this is for one that hangs
        .catch((error) => void why('payment not taken', error)); // AXP brings it once more, so this is no reason to say anything else than "being confirmed"
      if (written && !request.signal.aborted)
        meanwhile(paid.answered().catch((error) => void why('not written down that the data went out', error)));
      const next = comeBack(o, codeOf(taking.openId)) as NonNullable<ReturnType<typeof comeBack>>; // a first visit always has a next one
      const { body, type } = written ?? confirmingAnswer(p, `${origin}/.axp/o/${openingPath(next)}`);
      return new Response(body, { headers: { ...ANSWER_HEADERS, 'content-type': type } });
    }
    // AXP writes pages and long texts, nothing else. So a break-in there cannot offer a program for download under the publisher's name.
    const type = /^(text\/html|text\/plain)\s*(;|$)/i.exec(r.headers.get('content-type') ?? '')?.[1]?.toLowerCase();
    if (!type) throw new Error('AXP sent something that is not a page');
    return new Response((await readCapped(r, 25_000_000)) as Uint8Array<ArrayBuffer>, {
      headers: { ...ANSWER_HEADERS, 'content-type': `${type}; charset=utf-8` },
    });
  } catch (error) {
    why('link', error);
    const next = comeBack(o, o.again?.code ?? null);
    return sorry(
      'The sponsor service did not answer. If a payment had begun, it is made at most once.',
      next && `${origin}/.axp/o/${openingPath(next)}`,
    );
  }
}
