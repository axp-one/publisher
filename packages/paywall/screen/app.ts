// The data page in the browser of the person who looks after the data. It talks to `Desk` through the Worker (src/data-page.ts) and to nobody else.
import type { FrontPage, PageAtAxp } from '@axp/core';
import { type Company, csvOf, type Draft, draftOf, frontOf, NO_DRAFT, pasted } from '@axp/core/draft';
import { frontHtml } from '@axp/core/front-html';
import { freeRows, rowsOf, type Share } from '@axp/core/rows';
import { showMoney } from '@axp/core/show-money';
import { compared, counted, liveData, notCompared, type Verdict } from './check.ts';
import { devices, signIn, signOut } from './door.ts';
import { type Chosen, NotUsable, read } from './files.ts';
import { fill, h } from './h.ts';
import { html } from './read-html.ts';
import { questions } from './twice.ts';

interface FileInfo {
  id: string;
  name: string;
  size: number;
  rows: number | null;
  at: number;
  by: string;
  gone?: number;
  /** Not a file: fetched from the publisher's own website for each open. `key`: is there one? The key itself never comes back here. */
  live?: { address: string; has: string[]; key: boolean; times: number; bad?: Bad; good?: number };
}
interface Bad {
  why?: string;
  status?: number;
  field?: string;
}
interface PageInfo extends Partial<Pick<PageAtAxp, 'price'>> {
  id: string;
  path: string;
  title: string;
  pathAtAxp?: string;
  state: 'draft' | 'going' | 'live' | 'stopping' | 'stopped' | 'down' | 'needs';
  why?: string;
  /** The newest version. */
  now?: number;
  at?: number;
  by?: string;
  front?: FrontPage;
  file?: FileInfo;
  share?: Share;
}
interface All {
  company: Company | null;
  pages: PageInfo[];
  axp: 'ok' | 'refused' | 'no_answer';
  room: { used: number; bytes: number; writes: number };
  limits: { storage: number; bytesADay: number; writesADay: number };
  found?: { path: string; title: string; locked: boolean; company: string }[];
}
interface Settings {
  who: string;
  people: string[];
  /** With passkeys `who` is a number, and the names stand here. */
  names?: Record<string, string>;
  siteId: string;
  payTo: string;
  lowestPrice: string;
  address: string;
}
interface Entry {
  n: number;
  at: number;
  by: string;
  page: string;
  what: string;
  version?: number;
  of?: number;
  file?: string;
  was?: Company;
  newFile?: boolean;
  live?: true;
  rows?: number | null;
  check?: string;
  now: boolean;
  kept: boolean;
}
type Answer<T = object> = { code: string } & T;

/** Which door this is: our own with passkeys, or Cloudflare's login. The page is told, because it is the same page. */
const withPasskeys = document.body.dataset.login === 'passkeys';
let settings: Settings;
let all: All;
const main = h('main', { tabindex: '-1' });
const nav = h('nav', { 'aria-label': 'Data page' });
const banner = h('div', { role: 'status', class: 'banner', hidden: true });
/** What the open screen wants done when news arrive, and before it goes away. */
let onNews: () => void = () => {};
let onLeave: () => Promise<unknown> | undefined = () => undefined;
let unsavedHere = () => false;
/** Somebody signed in again in another tab and came back. */
let onBack: () => void = () => {};
/** The page that is being written on. Something slow may come back when another one is open already. */
let editor: object | undefined;
function nothingOpen() {
  forget();
  editor = undefined;
  onNews = () => {};
  onLeave = () => undefined;
  unsavedHere = () => false;
  onBack = () => {};
}

// --- talking to the Worker
class LoggedOut extends Error {}
/** The screen stays, and says itself why. */
class Stay extends Error {}
const SIGN_IN = [
  'Your sign-in has ended, or you may not use this page any more. What you typed stays here. ',
  h('a', { href: '/', target: '_blank', rel: 'noopener' }, 'Sign in in a new tab'),
  ', then come back and go on.',
];
function say(...what: Parameters<typeof fill> extends [Element, ...infer C] ? C : never) {
  banner.hidden = !what.length;
  delete banner.dataset.about;
  fill(banner, ...what);
}
async function send<T = object>(what: string, body: BodyInit, headers: Record<string, string> = {}): Promise<Answer<T>> {
  let r: Response;
  try {
    // "manual", because Cloudflare answers with a way to its login page when the sign-in has ended.
    r = await fetch(`/api/${what}`, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(what === 'upload' ? 180_000 : 20_000),
      redirect: 'manual',
      headers: { 'x-axp-desk': '1', ...headers },
    });
  } catch {
    return { code: 'no_connection' } as Answer<T>;
  }
  if (r.status === 0 || r.status === 404 || r.status === 401 || r.status === 403) {
    say(...SIGN_IN);
    throw new LoggedOut();
  }
  if (r.status === 429 || r.status >= 500) return { code: r.status === 429 ? 'day_used_up' : 'try_again' } as Answer<T>;
  const said = (await r.json().catch(() => ({ code: 'try_again' }))) as Answer<T>;
  if (banner.contains(SIGN_IN[1] as Node)) say();
  return said;
}
const ask = <T = object>(what: string, body: object = {}) => send<T>(what, JSON.stringify(body));
async function news(): Promise<boolean> {
  const said = await ask<All>('all');
  if (said.code !== 'ok') return false;
  all = said;
  return true;
}

// --- words
const when = (at: number) =>
  new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', ...(Date.now() - at > 300 * 86_400_000 ? { year: 'numeric' } : {}) }); // biome-ignore format: one line
const day = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
const sizeOf = (n: number) => (n < 1_000_000 ? `${Math.max(1, Math.round(n / 1_000))} KB` : `${(n / 1_000_000).toFixed(1)} MB`);
const rowsText = (n: number | null | undefined) => (n === null || n === undefined ? 'rows not counted' : n === 1 ? '1 row' : `${n} rows`);
const who = (by: string | undefined) => (by && settings.names?.[by]) || by || 'a year ago or more';
const MIDNIGHT = 'until midnight UTC';
const TROUBLE: Record<string, string> = {
  no_connection: 'No answer came. It may have been done or not, so look at this page again before you repeat it.',
  try_again: 'That did not work. Try again in a minute.',
  day_used_up: `Your Cloudflare account has used up its free day. This page is shut ${MIDNIGHT}.`,
  writes_used_up: `The day's changes are used up ${MIDNIGHT}. "Stop selling" still works. You can also take a page down, and put back a page or a company name that was there for more than a day.`,
  bytes_used_up: `50 MB were uploaded today. That is the limit ${MIDNIGHT}.`,
  starts_used_up: `Selling was started 50 times today. That is the limit ${MIDNIGHT}.`,
  storage_full: 'The storage is full. Delete files that nobody needs. They are gone after 7 days.',
  file_size: 'This file is empty or larger than 2 MB.',
  too_large: 'That is too much text.',
  no_company: 'Write down your company and its website first.',
  no_file: 'This page needs a file with its locked data. The one that was here is gone or was deleted.',
  no_such_page: 'This page does not exist any more.',
  no_such_version: 'This version is not kept any more.',
  no_key: 'The key of this source is not kept any more. Enter address and key again.',
  no_live_here: 'This installation can’t fetch live data. Upload a file instead.',
  removed_meanwhile:
    'Somebody removed this page’s source while your website was asked. Nothing was saved. Enter the key again if you still want to use it.',
  tries_used_up: `You asked your website 20 times today. That is the limit ${MIDNIGHT}. Removing a source still works.`,
  not_taken_over: 'Load this page again.',
  not_readable: 'This page is out of date. Load it again.',
  path_taken: 'Another page of yours still stands at this address. Take that one down first.',
  too_many_pages: 'There can be 50 pages at most.',
  path_not_usable: 'No page can stand at this address. Change its path in your AXP account.',
  text_too_long: 'All your pages together have more text than fits (200 KB). Make some of them shorter.',
};
/** What the publisher's own website did. */
const SOURCE: Record<string, string> = {
  refused: 'Your website refused the key.',
  forbidden: 'Your website refused us. The key may be wrong, or its protection against bots may have stopped us.',
  pay: 'Your website still asks for payment. The key doesn’t open the paywall.',
  moved: 'This address sends visitors on to another one. Enter the final address.',
  nothing: 'There is nothing at this address.',
  too_often: 'Your website says we asked too often.',
  not_json: 'Your website didn’t send JSON. We can only sell JSON for now.',
  not_object: 'The data must be an object with named fields, not a list.',
  no_fields: 'The data has no named fields that we could look for.',
  slow: 'Your website took too long. We wait 2 seconds at most.',
  no_connection: 'We couldn’t reach this address.',
  too_large: 'The data is too large. The limit is 1.9 MB.',
  repeats: 'Your website repeats the key in its answer. Whoever opens the page would get it, so this can’t go on sale.',
  bad_key: 'The key has a space or a character in it that doesn’t belong there. Copy it again.',
  short_key: 'This key is too short. It needs at least 16 characters.',
  bad_address: 'Enter the whole address, beginning with https://, without a name or password in it.',
  own_address: 'This is the address of this program itself. Enter the one where your website gives out the data.',
  key_in_address: 'The key stands in the address. Addresses land in logs, so enter it only in the field for the key.',
};
const sourceWords = (b: Bad | undefined) =>
  b?.why === 'field'
    ? `The field “${b.field}” is missing.`
    : b?.why === 'status'
      ? `Your website answered with error ${b.status}.`
      : (SOURCE[b?.why ?? ''] ?? (TROUBLE.try_again as string));
const trouble = (said: { code: string } & Bad) => (said.code === 'source' ? sourceWords(said) : (TROUBLE[said.code] ?? (TROUBLE.try_again as string))); // biome-ignore format: long lines
const STATE: Record<PageInfo['state'], [string, string]> = {
  draft: ['', 'Not published'],
  going: ['wait', 'Going live'],
  live: ['ok', 'Live'],
  stopping: ['wait', 'Being stopped'],
  stopped: ['', 'Not selling'],
  down: ['', 'Taken down'],
  needs: ['bad', 'Needs you'],
};
function whyOf(p: PageInfo): string {
  const late = p.state === 'needs';
  if (p.why === 'gone_at_axp') return 'AXP does not have this page any more, so nobody gets an offer. Look in your AXP account.';
  if (p.why === 'other_path') return `AXP looks for it at ${p.pathAtAxp}. Publish it again to move it there, or change the path in your AXP account.`;
  if (p.why === 'refused') return 'AXP does not know this website yet. Press "Check now" for it in your AXP account.';
  if (p.why === 'storage') return late ? 'Cloudflare’s storage has refused this for a day.' : 'Cloudflare’s storage is busy. It is tried again by itself.';
  if (p.why === 'axp') return late ? 'AXP has not answered for a day, so no offers come.' : 'Your side is done. AXP has not answered yet and is asked again by itself.';
  if (p.why === 'site') return 'Your program is busy. It is tried again by itself.';
  if (p.why === 'source') return `Nobody can open it, and nobody pays. ${sourceWords(p.file?.live?.bad)}`;
  if (p.why === 'removed') return 'Its source and key were removed. Choose new data to sell again.';
  if (p.why === 'deleted') return 'Its data was deleted. Upload new data to sell again.';
  if (p.state === 'stopping') return 'It may still be sold for a moment. This is tried again by itself.';
  if (p.state === 'going') return 'Every visitor sees it within about two minutes. You can close this page.';
  return p.state === 'stopped' ? 'The free page stands, without offers.' : p.state === 'down' ? 'Nobody sees this page.' : '';
} // biome-ignore format: long lines
const tag = (p: PageInfo) => h('span', { class: `tag ${STATE[p.state][0]}` }, STATE[p.state][1]);

// --- small parts
const button = (text: string, click: () => unknown, kind = 'btn') =>
  h('button', { type: 'button', class: kind, on: { click: (e) => run(e.currentTarget as HTMLButtonElement, click) } }, text);
/** One press at a time, and no fault goes unseen. */
async function run(b: HTMLButtonElement | undefined, work: () => unknown) {
  if (b?.getAttribute('aria-disabled') === 'true') return;
  b?.setAttribute('aria-disabled', 'true');
  try {
    await work();
  } catch (error) {
    if (!(error instanceof LoggedOut)) say(TROUBLE.try_again);
  } finally {
    b?.removeAttribute('aria-disabled');
  }
}
const { twice, forget } = questions(button);
const table = (rows: string[][], heading?: string[]) =>
  h(
    'div',
    { class: 'scroll' },
    h(
      'table',
      {},
      heading && h('thead', {}, h('tr', {}, ...heading.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c))))),
    ),
  );
let number = 0;
function field(label: string, input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, help?: string) {
  input.id = `f${++number}`;
  return [h('label', { for: input.id }, label, help && h('span', { class: 'soft' }, ` ${help}`)), input];
}
const head = (title: string, more: (Node | string | false)[] = [], actions: Node[] = [], back?: Node) =>
  h('div', { class: 'head' }, h('div', {}, back, h('h1', {}, title), ...more), h('div', { class: 'row' }, ...actions));

// --- going from one screen to another. The address in the bar is /#edit/<page>, so that "back" works.
const go = (to: string) => {
  if (location.hash === `#${to}`) void show();
  else location.hash = to;
};
const link = (text: string, to: string) => h('a', { href: `#${to}` }, text);
let shown = 0;
/** The screen that is open, as it stands in the address. */
let standing = '';
async function show() {
  let to = location.hash.slice(1);
  const mine = ++shown;
  const leave = () => button('Leave without saving', () => { say(); nothingOpen(); go(to); }, 'link'); // biome-ignore format: one thing
  const about = (...what: (Node | string)[]) => { say(...what); banner.dataset.about = 'saving'; }; // biome-ignore format: one thing
  const slow = setTimeout(() => about('Saving what you typed. ', leave()), 1_500);
  try {
    await onLeave();
    if (banner.dataset.about === 'saving') say();
  } catch (error) {
    // What was typed stands only here, so this screen stays.
    if (mine !== shown) return;
    window.history.replaceState(null, '', `#${standing}`);
    if (error instanceof Stay) {
      if (banner.dataset.about === 'saving') say();
      return;
    }
    if (!(error instanceof LoggedOut)) about('What you typed is not saved, so this page stays open. ', button('Try again', () => { say(); go(to); }, 'link'), ' ', leave()); // biome-ignore format: one line
    return;
  } finally {
    clearTimeout(slow);
  }
  if (mine !== shown) return;
  nothingOpen();
  standing = to;
  let [at = '', id = ''] = to.split('/');
  if (!(await news())) {
    if (mine === shown) fill(main, h('p', {}, 'This page did not load. '), button('Try again', show));
    return;
  }
  if (mine !== shown) return; // somebody went on while this one loaded
  // Fresh from the Install button there is one page, and nothing on it yet. So there is only one thing to do here.
  const only = all.pages?.length === 1 && all.pages[0]?.state === 'draft' ? all.pages[0] : undefined;
  if (withPasskeys && !to && only) {
    window.history.replaceState(null, '', `#edit/${only.id}`);
    to = standing = `edit/${only.id}`;
    [at, id] = ['edit', only.id];
  }
  const screen = all.found
    ? takeOver()
    : at === 'edit' && all.pages.some((p) => p.id === id)
      ? await edit(id)
      : at === 'history'
        ? await history(id || undefined)
        : at === 'settings'
          ? await settingsScreen()
          : pages();
  if (mine !== shown) return;
  const place = at === 'edit' ? 'pages' : at || 'pages';
  fill(
    nav,
    h('b', {}, all.company?.name ?? 'Data page'),
    h('small', {}, all.company ? 'Data page' : settings.address),
    ...([['pages', 'Pages'], ['history', 'History'], ['settings', 'Settings']] as const).map(([to, text]) =>
      h('a', { href: `#${to}`, 'aria-current': place === to && 'page' }, text)),
    h('div', { class: 'who' }, who(settings.who), h('br'), withPasskeys ? button('Sign out', endSession, 'link') : 'Signed in with Cloudflare Access'),
  ); // biome-ignore format: a list
  fill(main, ...screen);
  drawn = JSON.stringify(all.pages);
  if ('open' in screen) (screen.open as () => void)();
  scrollTo(0, 0);
}
/** The pages as they were when the screen was last drawn. */
let drawn = '';
setInterval(() => {
  const waits = withPasskeys && all?.axp === 'refused';
  if (document.hidden || !(waits || all?.pages?.some((p) => p.state === 'going' || p.state === 'stopping'))) return;
  news().then((ok) => {
    if (ok && waits && all.axp !== 'refused') return show();
    const now = JSON.stringify(all.pages);
    if (!ok || now === drawn) return; // nothing new: whoever goes through the screen with the keyboard keeps their place
    drawn = now;
    onNews();
  }, () => {});
}, 10_000); // biome-ignore format: one thing

// --- the screens
function takeOver() {
  const names = [...new Set((all.found ?? []).map((p) => p.company))];
  const begin = async () => {
    const said = await ask('take_over');
    if (said.code !== 'ok') return say(trouble(said));
    go('pages');
  };
  const late = h('p', { class: 'soft' }, 'Did you use the axp command in the last two minutes? Then wait, and load this page again: its last change may be missing here.');
  // Whoever got the program from the Install button never had that command.
  if (!names.length && withPasskeys) return [head('Begin', [h('p', { class: 'soft' }, 'Your pages are looked after here. The data stays in your own Cloudflare account.')]), h('p', {}, button('Begin', begin, 'btn go'))];
  if (!names.length) return [head('Begin', [h('p', { class: 'soft' }, 'No pages of the axp command were found here, so you begin with nothing.')]), late, h('p', {}, button('Begin', begin, 'btn go'))];
  return [
    head('Take over your pages', [h('p', { class: 'soft' }, 'The axp command wrote these. From now on they are looked after here, and the command steps aside. Nothing changes for visitors.')]),
    names.length > 1 && h('div', { class: 'box info' }, `Your pages name different companies: ${names.join(', ')}. Here all pages name the same one. With your next change that is “${names[0]}”, and you can write another under Pages.`),
    table((all.found ?? []).map((p) => [p.title, p.path, p.locked ? 'Has locked data' : 'No locked data']), ['Page', 'Address', 'Data']),
    late,
    h('p', {}, button('Take them over', begin, 'btn go')),
  ];
} // biome-ignore format: long lines

function company(done: () => unknown) {
  const [name, url, wrong] = [h('input', { maxlength: '100', is: { value: all.company?.name ?? '' } }), h('input', { type: 'url', maxlength: '500', placeholder: 'https://', is: { value: all.company?.url ?? '' } }), h('p', { class: 'wrong', role: 'alert' })];
  const save = async () => {
    fill(wrong);
    const said = await ask('company', { name: name.value, url: url.value.trim() });
    if (said.code === 'text') return fill(wrong, 'Write the name, at most 100 characters, and the address of your website, beginning with https://');
    if (said.code !== 'ok') return fill(wrong, trouble(said));
    await news();
    done();
  };
  return h('section', { class: 'card' }, h('h2', {}, 'Your company'), h('p', { class: 'soft' }, 'Visitors and assistants see it on every page.'), ...field('Name', name), ...field('Website', url), wrong, h('p', {}, button('Save', save, 'btn go')));
} // biome-ignore format: long lines

function pages() {
  const body = h('tbody');
  const list = h('div', { class: 'list' }, h('table', {}, h('thead', {}, h('tr', {}, ...['Page', 'State', 'Locked rows', 'Last change'].map((t) => h('th', { scope: 'col' }, t)))), body));
  const draw = () =>
    fill(body, ...all.pages.map((p) => h('tr', {},
      h('td', {}, link(p.title, `edit/${p.id}`), h('div', { class: 'soft' }, p.path)),
      h('td', {}, tag(p), whyOf(p) && h('div', { class: 'soft' }, whyOf(p))),
      h('td', {}, p.file && p.file.rows !== null ? p.file.rows : ''),
      h('td', {}, p.at ? when(p.at) : '', p.at && h('div', { class: 'soft' }, who(p.by))),
    )));
  draw();
  onNews = draw;
  const { used, bytes, writes } = all.room;
  const line = h('p', { class: 'soft' });
  const change = () => fill(line, `Shown on every page: ${all.company?.name}, ${all.company?.url}. `, button('Change', () => line.replaceWith(company(show)), 'link'));
  if (all.company) change();
  return [
    head('Pages', [h('p', { class: 'soft' }, settings.address)]),
    all.axp === 'refused' && withPasskeys && h('div', { class: 'box info' }, 'AXP is checking your wallet’s signature. Your page appears here by itself, usually within a minute.'),
    all.axp === 'refused' && !withPasskeys && h('div', { class: 'box bad' }, 'AXP does not know this website yet. Press "Check now" for it in your AXP account, then load this page again.'),
    all.axp === 'no_answer' && h('div', { class: 'box info' }, 'AXP gives no answer right now, so new pages may be missing here. Your pages and sales go on.'),
    all.company ? line : company(show),
    all.pages.length ? list : all.axp === 'ok' && h('div', { class: 'box info' }, 'There is no page yet. Make one in your AXP account, with its price. Then it stands here.'),
    h('p', { class: 'soft foot' }, `Storage: ${sizeOf(used)} of ${sizeOf(all.limits.storage)}. Today: ${sizeOf(bytes)} of ${sizeOf(all.limits.bytesADay)} uploaded, ${writes} of ${all.limits.writesADay} changes to Cloudflare’s storage.`),
  ];
} // biome-ignore format: long lines

/** What was typed and chosen for one page. It stays while the window is open, also when saving fails. */
interface Work {
  draft: Draft;
  /** An uploaded file that shall go live with it. */
  file: FileInfo | undefined;
  /** The rows of a file that is in this browser, and how it came here. */
  here: { rows: string[][]; name: string } | undefined;
  verdict: Verdict | undefined;
  /** Counted in an earlier visit, for exactly this text and file. */
  saved: Share | undefined;
  /** The file of this draft is not kept any more. Without a word it would go live with the data of before. */
  lost: boolean;
  ticked: boolean;
  base: number | undefined;
  changed: boolean;
}
async function edit(id: string) {
  const said = await ask<{ now?: number; files: FileInfo[]; draft?: { draft: Draft; file?: FileInfo; share?: Share; base?: number; lost?: true; at: number } }>('page', { page: id });
  if (said.code !== 'ok') return [h('p', {}, trouble(said))];
  const page = () => all.pages.find((p) => p.id === id) as PageInfo;
  const live = () => (page().front ? draftOf(page().front as FrontPage) : { ...NO_DRAFT, title: page().title });
  const old = said.draft;
  let files = said.files;
  const w: Work = {
    draft: old?.draft ?? live(), file: old?.file, here: undefined, verdict: undefined, saved: old?.share, lost: !!old?.lost, ticked: false,
    base: old ? old.base : page().now, changed: !!old,
  };
  const from = () => all.company ?? { name: 'Your company', url: 'https://example.com/' };

  // Saving, a little after the last key
  const saving = h('span', { class: 'soft', role: 'status' }, old ? `Your draft of ${when(old.at)}.` : '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsaved = false;
  let running: Promise<void> | undefined;
  /** One at a time. */
  const start = () => {
    const run: Promise<void> = store().finally(() => { if (running === run) running = undefined; }); // biome-ignore format: one thing
    running = run;
    return run;
  };
  const settled = async () => { while (running) await running.catch(() => {}); }; // biome-ignore format: one thing
  /** Comes back when everything typed is saved, also what was typed meanwhile. The caller hears of it when it fails. */
  const save = async () => {
    clearTimeout(timer);
    while (running || unsaved) await (running ? running.catch(() => {}) : start());
  };
  /** A little after the last key. When the one before is still on its way, a little later. */
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => (running ? soon() : unsaved && void start().catch(() => {})), 2_000);
  };
  /** Set while it is being published: did it work? */
  let publishing: Promise<boolean> | undefined;
  const me = {};
  const leaving = async () => {
    if (publishing && !(await publishing)) throw new Stay();
    await save();
  };
  async function store() {
    unsaved = false;
    fill(saving, 'Saving…');
    try {
      const r = await ask('save', { page: id, draft: w.draft, file: w.file?.id, share: w.verdict?.share ?? w.saved, base: w.base, ...(w.lost ? { lost: true } : {}) });
      if (r.code !== 'ok') throw new Error(r.code === 'no_connection' ? 'There is no connection.' : trouble(r));
      if (!unsaved) fill(saving, 'Saved as a draft. Only you see it.');
      if (!unsaved && banner.dataset.about === 'saving') say();
    } catch (error) {
      unsaved = true;
      fill(saving, error instanceof LoggedOut ? 'Not saved yet.' : `Not saved yet. ${(error as Error).message}`);
      throw error;
    }
  }
  let checking = 0;
  const changed = () => {
    Object.assign(w, { changed: true, ticked: false, saved: undefined, verdict: undefined });
    unsaved = true;
    soon();
    drawPreview();
    drawFoot();
    void check();
  };

  // The check. It runs here and nowhere else.
  async function check() {
    const mine = ++checking;
    await new Promise((ok) => setTimeout(ok, 400)); // not at every key
    if (mine !== checking) return;
    const front = frontOf(w.draft, from());
    let v: Verdict | undefined;
    if (w.here) {
      const fronts = [...all.pages.flatMap((p) => (p.front && p.id !== id && p.state !== 'down' ? [{ path: p.path, front: p.front }] : [])), { path: page().path, front }];
      v = compared(await freeRows(w.here.rows, fronts, () => new Promise((ok) => setTimeout(ok))), page().share);
    } else if (w.lost) v = undefined;
    else if (w.saved) v = compared({ total: w.saved.total, count: w.saved.free, rows: [], short: [], rest: [] }, page().share);
    else if ((w.file ?? page().file)?.live) v = liveData;
    else if (w.file) v = notCompared(w.file.name);
    else v = counted(front, page().front, page().file?.rows ?? null);
    if (mine !== checking) return;
    w.verdict = v;
    drawCheck();
    drawFoot();
  }

  // 1. The free part
  const input = (name: 'title' | 'caption', max: number) => h('input', { maxlength: max, is: { value: w.draft[name] }, on: { input: (e) => { w.draft = { ...w.draft, [name]: (e.target as HTMLInputElement).value }; changed(); } } });
  const area = (name: 'text' | 'notes', rows: number) => h('textarea', { rows, is: { value: w.draft[name] }, on: { input: (e) => { w.draft = { ...w.draft, [name]: (e.target as HTMLTextAreaElement).value }; changed(); } } });
  const sample = h('div');
  function drawSample() {
    const { head: top, rows } = w.draft;
    const wide = Math.max(top.length, ...rows.map((r) => r.length));
    const long = [top, ...rows].flat().some((c) => c.length > 300);
    const wrong = wide > 12 ? `This has ${wide} columns. At most 12 fit.` : rows.length > 50 ? `This has ${rows.length} rows. At most 50 fit, and few are better.` : long ? 'A cell may have at most 300 characters.' : top.length && !rows.length ? 'That is only a heading. Add at least one row.' : '';
    const put = h('textarea', { rows: 5, placeholder: 'Copy the cells in Excel or Google Sheets and paste them here. The first row is the heading.' });
    const use = () => {
      const [first = [], ...rest] = pasted(put.value);
      w.draft = { ...w.draft, head: first, rows: rest };
      drawSample();
      changed();
    };
    const open = () => { fill(sample, ...field('Sample rows', put, 'the first row is the heading'), h('p', { class: 'row' }, button('Use these rows', use), button('Cancel', drawSample, 'link'))); put.focus(); };
    fill(sample, h('p', { class: 'label' }, 'Sample rows ', h('span', { class: 'soft' }, 'a few that everybody gets, up to 12 columns and 50 rows')),
      top.length > 0 && table(rows.slice(0, 50), top), wrong && h('p', { class: 'wrong' }, wrong),
      h('p', { class: 'row' }, button(top.length ? 'Paste other rows' : 'Paste rows from a spreadsheet', open), top.length > 0 && button('Take the table out', () => { w.draft = { ...w.draft, head: [], rows: [], caption: '' }; drawSample(); changed(); }, 'link')),
      ...(top.length ? field('Heading of the table', input('caption', 300), 'if you like') : []));
  }
  drawSample();
  const free = h('section', { class: 'card' }, h('h2', {}, 'Free for everybody'), h('p', { class: 'soft' }, 'Visitors and assistants read this without paying.'),
    ...field('Title', input('title', 200)), ...field('Text', area('text', 6), 'with an empty line between paragraphs'), sample, ...field('About this data', area('notes', 3), 'if you like, one point in each line: where it comes from, how often it changes'));

  // 2. The locked part
  const locked = h('div');
  const chooser = h('input', { type: 'file', accept: '.csv,.tsv,.json,.txt,.md,.html,.htm', hidden: true, on: { change: () => void run(undefined, choose) } });
  let toCompare = false;
  const pick = (compareOnly: boolean) => { toCompare = compareOnly; chooser.value = ''; chooser.click(); };
  async function choose() {
    const f = chooser.files?.[0];
    if (!f) return;
    // Looked at before it is read, so that a film chosen by mistake doesn't fill the memory.
    try {
      if (f.size > 20_000_000) throw new NotUsable('This file is larger than 2 MB, and that is the limit here.');
      look(read(f.name, new Uint8Array(await f.arrayBuffer())), toCompare);
    } catch (error) {
      drawLocked(error instanceof NotUsable ? error.message : 'This file could not be read.');
    }
  }
  /** Shows what was read and asks whether it is right. Nothing has left this computer yet. */
  function look(c: Chosen, compareOnly: boolean) {
    const box = h('input', { type: 'checkbox', is: { checked: true }, on: { change: () => draw() } });
    const isTable = c.type === 'text/csv';
    const rows = () => rowsOf(c.text, c.type, { html, noHeading: !isTable || !box.checked }).filter((r) => r.some(Boolean));
    const space = h('div');
    const draw = () => {
      const got = rows();
      const top = isTable && box.checked ? rowsOf(c.text, c.type, { html, noHeading: true })[0] : undefined;
      const odd = c.guessed ? got.filter((r) => r.some((x) => /[^\x20-\x7e]/.test(x))).slice(0, 3) : [];
      const short = (r: string[]) => r.slice(0, 12).map((x) => (x.length > 80 ? `${x.slice(0, 80)}…` : x));
      fill(space, h('p', {}, h('b', {}, c.name), `, ${rowsText(got.length)}. Are these rows right?`), table(got.slice(0, 3).map(short), top && short(top)),
        odd.length > 0 && h('p', {}, 'This file does not say which letters it uses. Are these words right?'), odd.length > 0 && table(odd.map(short)));
    };
    draw();
    const use = async () => {
      const got = rows();
      if (compareOnly) {
        w.here = { rows: got, name: c.name };
        drawLocked();
        Object.assign(w, { ticked: false, verdict: undefined });
        return check();
      }
      const about = { page: id, name: c.name, rows: got.length, type: c.type };
      const up = await send<{ file: string }>('upload', new TextEncoder().encode(c.text), { 'x-axp-file': encodeURIComponent(JSON.stringify(about)), 'content-type': 'application/octet-stream' });
      if (up.code !== 'ok') return drawLocked(trouble(up));
      w.file = { id: up.file, name: c.name, size: new TextEncoder().encode(c.text).length, rows: got.length, at: Date.now(), by: settings.who };
      files = [w.file, ...files];
      w.here = { rows: got, name: c.name };
      w.lost = false;
      changed();
      drawLocked();
    };
    fill(locked, h('div', { class: 'box info' }, space, isTable && h('label', { class: 'tick' }, box, 'The first line is a heading'),
      h('p', { class: 'row' }, button(compareOnly ? 'Yes, compare it' : 'Yes, use this file', use, 'btn go'), button('No', () => drawLocked(), 'btn')), h('p', { class: 'soft' }, compareOnly ? 'It stays on your computer.' : 'Read on your computer. It is uploaded to your own Cloudflare account when you say yes.')));
  }
  function pasteLocked() {
    const put = h('textarea', { rows: 8, placeholder: 'Copy the cells in Excel or Google Sheets and paste them here.' });
    fill(locked, ...field('Locked rows', put), h('p', { class: 'row' }, button('Go on', () => {
      const rows = pasted(put.value);
      if (!rows.length) return;
      const text = csvOf(rows);
      if (new TextEncoder().encode(text).length > 2_000_000) return drawLocked('That is more than 2 MB, and that is the limit here.');
      look({ name: 'Pasted cells.csv', type: 'text/csv', text, guessed: false }, false);
    }, 'btn go'), button('Cancel', () => drawLocked(), 'btn')));
    put.focus();
  }
  /**
   * Address, key and fields are one thing and are always entered together, from empty fields. So the screen never asks for a key next to an address
   * that somebody else may have left here.
   */
  function fetchForm(wrong?: string, was = '') {
    const address = h('input', { type: 'url', maxlength: '2000', placeholder: 'https://', autocomplete: 'off', is: { value: was } });
    const key = h('input', { type: 'password', maxlength: '4000', autocomplete: 'new-password', spellcheck: 'false' });
    const space = h('div', { 'aria-live': 'polite' });
    let mine = 0;
    const no = (text: string) => fill(space, h('p', { class: 'wrong', role: 'alert' }, text));
    const tryIt = async () => {
      const round = ++mine;
      fill(space, h('p', { class: 'soft' }, 'Asking your website…'));
      const typed = { address: address.value.trim(), key: key.value.trim() };
      const r = await ask<{ host: string; fields: string[]; more: number; size: number; ms: number; free: boolean }>('try', { page: id, ...typed });
      if (round !== mine) return;
      if (r.code !== 'ok') return no(trouble(r));
      const boxes = r.fields.map((f) => ({ f, box: h('input', { type: 'checkbox', on: { change: () => draw() } }) }));
      const go = h('p', { class: 'row' });
      const before = page().file?.live?.address;
      const other = before && URL.parse(before)?.host !== r.host ? URL.parse(before)?.host : undefined;
      const use = async () => {
        const has = boxes.filter((b) => b.box.checked).map((b) => b.f);
        clearTimeout(timer);
        await settled();
        const s = await ask<{ file: FileInfo }>('source', { page: id, ...typed, has, draft: w.draft, base: w.base });
        typed.key = '';
        key.value = '';
        if (s.code !== 'ok') return fetchForm(trouble(s));
        Object.assign(w, { file: s.file, here: undefined, lost: false });
        changed();
        drawLocked();
      };
      const draw = () => {
        const b = button('Use this', use, 'btn go');
        b.disabled = !boxes.some((x) => x.box.checked);
        fill(go, b);
      };
      draw();
      fill(space, h('div', { class: 'box ok' }, `It works: ${sizeOf(r.size)} in ${(r.ms / 1_000).toFixed(1)} seconds.`),
        r.ms > 1_000 && h('div', { class: 'box info' }, 'That is slow. Some readers will get nothing, because we wait 2 seconds at most.'),
        r.free && h('div', { class: 'box bad' }, 'Your website gives the same fields without the key. Everybody can read this for free.'),
        h('fieldset', {}, h('legend', { class: 'label' }, 'Which fields must always be there? ', h('span', { class: 'soft' }, 'Tick at least one. Without them nothing is sold.')),
          ...boxes.map(({ f, box }) => h('label', { class: 'tick' }, box, f)), r.more > 0 && h('p', { class: 'soft' }, `And ${r.more} more that are not shown.`)),
        h('p', {}, 'For each open, your key goes to'), h('p', { class: 'host' }, r.host), other && h('div', { class: 'box bad' }, `Until now it was ${other}. Go on only if you know why this is another website.`), go);
    };
    for (const x of [address, key]) x.addEventListener('input', () => { mine++; fill(space); }); // what was tried is not what stands there now
    fill(locked, wrong && h('div', { class: 'box bad', role: 'alert' }, wrong),
      ...field('Address of the data', address, 'the final one, where your website gives out JSON'),
      ...field('Key', key, 'We send it as Authorization: Bearer'),
      h('p', { class: 'soft' }, 'Make a key for this alone, which can only read, and only this data. It is kept in your own Cloudflare account and never shown again. Whoever may edit Workers in that account could read it.'),
      h('p', { class: 'row' }, button('Try it', tryIt, 'btn'), button('Cancel', () => drawLocked(), 'link')), space);
    address.focus();
  }
  function drawLocked(wrong?: string) {
    const p = page();
    const source = (label: string, f: FileInfo, l: NonNullable<FileInfo['live']>) => [h('dt', {}, label), h('dd', {}, `Fetched from ${l.address} each time`,
      h('div', { class: 'soft' }, `Always has: ${l.has.join(', ')}`), h('div', { class: 'soft' }, l.key ? `Key: set by ${who(f.by)}, ${when(f.at)}. It is never shown.` : 'Key: removed'),
      l.good && h('div', { class: 'soft' }, `Last seen working: ${when(l.good)}, give or take an hour`), l.key && l.times > 0 && h('div', { class: 'wrong' }, `The last ${l.times === 1 ? 'time' : `${l.times} times`} it failed. ${sourceWords(l.bad)}`))];
    const line = (label: string, f: FileInfo) => f.live ? source(label, f, f.live) : [h('dt', {}, label), h('dd', {}, `${f.name}, ${rowsText(f.rows)}, ${sizeOf(f.size)}`, h('div', { class: 'soft' }, `${when(f.at)}, ${who(f.by)}`))];
    const others = files.filter((f) => f.id !== p.file?.id && f.id !== w.file?.id);
    const gone = p.file?.gone;
    const change = async (what: 'delete' | 'undelete', file: string) => {
      const r = await ask(what, { page: id, file });
      if (r.code !== 'ok' && r.code !== 'trying') return drawLocked(trouble(r));
      if (w.file?.id === file && what === 'delete') { w.file = undefined; w.here = undefined; changed(); }
      const [fresh] = await Promise.all([ask<{ files: FileInfo[] }>('page', { page: id }), news()]);
      files = fresh.files ?? files;
      drawLocked(r.code === 'trying' ? 'It is being taken off sale. That can take some seconds.' : undefined);
      drawTop();
    };
    const again = async () => {
      const r = await ask('retry', { page: id });
      await news();
      drawLocked(r.code === 'ok' ? undefined : trouble(r));
      drawTop();
      if (r.code === 'ok') say('It works. Your website gave the data.');
    };
    const removeSource = async () => {
      await settled();
      const r = await ask('remove', { page: id });
      if (r.code !== 'ok' && r.code !== 'trying') return drawLocked(trouble(r));
      if (w.file?.live) { w.file = undefined; w.here = undefined; changed(); }
      await news();
      drawLocked();
      drawTop();
      say(`${r.code === 'trying' ? 'It is being taken off sale. That can take some seconds. ' : ''}The source and its key are removed here. To be safe, also switch this key off on your website.`);
    };
    const liveNow = !!p.file?.live?.key;
    const hasLive = liveNow || !!w.file?.live;
    const onSale = liveNow && ['live', 'going', 'needs'].includes(p.state);
    const remove = (f: FileInfo) => f.gone ? h('span', { class: 'row' }, h('span', { class: 'soft' }, `Gone for good on ${day(f.gone)}`), button('Take it back', () => change('undelete', f.id), 'link'))
      : twice(`delete/${f.id}`, f.id === p.file?.id ? `Delete ${f.name}` : 'Delete', f.id === p.file?.id ? 'It goes off sale now. After 7 days it is gone for good, also for somebody whose payment is still unclear then.' : 'After 7 days it is gone for good.', () => change('delete', f.id), 'link');
    fill(locked,
      wrong && h('div', { class: 'box bad', role: 'alert' }, wrong),
      w.lost && h('div', { class: 'box bad' }, 'The data that you chose for this draft is not kept any more. Choose it again', p.file && !p.file.gone ? ', or go on with the data of before.' : '.',
        p.file && !p.file.gone && h('p', { class: 'row' }, button('Go on with the data of before', () => { w.lost = false; changed(); drawLocked(); }))),
      h('dl', { class: 'wide' }, ...(w.file ? line('Goes live next', w.file) : []), ...(p.file ? line(p.state === 'live' || p.state === 'going' ? 'On sale now' : gone ? (p.file.live ? 'Removed' : 'Deleted') : 'Not on sale', p.file) : [])),
      !p.file && !w.file && h('p', {}, 'There is no data yet.'),
      hasLive && h('p', { class: 'row' }, liveNow && button('Try again', again), button('Replace', () => fetchForm()),
        twice('source', 'Remove', `Remove the source and its key? ${onSale ? 'The page goes off sale at once. ' : ''}This can’t be undone.`, removeSource, 'link')),
      h('p', { class: 'row' }, button(p.file || w.file ? 'Upload a file' : 'Choose a file', () => pick(false)), button('Paste cells', pasteLocked), !hasLive && button('Fetch it from your website each time', () => fetchForm()), h('span', { class: 'soft' }, 'Files: CSV, JSON, text or HTML, up to 2 MB')),
      p.file && !p.file.live && h('p', {}, remove(p.file)),
      others.length > 0 && h('div', {}, h('p', { class: 'label' }, 'Other files kept for this page'), ...others.slice(0, 20).map((f) => h('div', { class: 'file' }, h('span', {}, `${f.name}, ${rowsText(f.rows)}, ${when(f.at)}`), remove(f)))));
  }
  const data = h('section', { class: 'card' }, h('h2', {}, 'Locked data'), h('p', { class: 'soft' }, 'Delivered only when a sponsor pays. Nobody can read it here again, not even you. AXP sees the data of an open that was paid for: it fetches it to pass it on, or to check it.'), locked, chooser);

  // 3. Before it goes live
  const checkBox = h('section', { class: 'card', 'aria-live': 'polite' });
  checkBox.hidden = true; // until there is something to say
  function drawCheck() {
    const v = w.verdict;
    checkBox.hidden = !v || w.lost || !w.changed || !(w.file || page().file);
    if (!v) return;
    const live = !!(w.file ?? page().file)?.live;
    const box = v.tick && h('label', { class: 'tick' }, h('input', { type: 'checkbox', is: { checked: w.ticked }, on: { change: (e) => { w.ticked = (e.target as HTMLInputElement).checked; drawFoot(); } } }), v.tick);
    fill(checkBox, h('h2', {}, 'Before it goes live'), h('div', { class: `box ${v.mood}` }, v.text, box),
      !w.here && (page().file || w.file) && !live && h('p', {}, button('Choose the file again', () => pick(true))),
      !live && h('p', { class: 'soft' }, w.here ? `“${w.here.name}” was compared with your pages here, not with the rest of your website.` : 'This looks at your pages here, not at the rest of your website.'));
  }

  // 4. Publish
  const foot = h('div', { class: 'foot' });
  const wrongs = h('div', { role: 'alert' });
  const WRONG: Record<string, string> = {
    title: 'The title is missing or longer than 200 characters.', text: 'Write at least one paragraph. There can be 40, each with up to 3,000 characters.', from: 'Write down your company and its website first, under Pages.',
    sample: 'The sample table needs a heading and 1 to 50 rows, with at most 12 columns and 300 characters in a cell.', notes: 'There can be 40 points, each with up to 3,000 characters.',
  };
  async function publish() {
    fill(wrongs);
    const v = w.verdict;
    if (!v || publishing) return;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    publishing = promise;
    // Nothing is typed or saved while it goes out: a draft that arrives after it would come back with the old number.
    clearTimeout(timer);
    left.inert = true;
    let r: Answer<{ issues?: { at: string[] }[]; now?: number; by?: string; at?: number }> = { code: 'try_again' };
    try {
      await settled();
      clearTimeout(timer);
      r = await ask('publish', { page: id, draft: w.draft, file: w.file?.id, share: v.share, base: w.base, check: v.check });
    } finally {
      left.inert = false;
      publishing = undefined;
      if (r.code === 'ok') unsaved = false;
      resolve(r.code === 'ok');
    }
    if (r.code !== 'ok') {
      foot.querySelector('button')?.focus();
      if (unsaved) soon();
    }
    if (r.code === 'other_version') {
      const mine = r.by === settings.who;
      const on = async () => { await news(); w.base = r.now; fill(wrongs); drawLocked(); unsaved = true; await save(); await check(); };
      const what = mine ? `You published this page already, on ${when(r.at as number)}. If your last try gave no answer, it worked. ` : `${who(r.by)} published this page on ${when(r.at as number)}, after you began. Your draft is kept. `;
      return fill(wrongs, h('div', { class: 'box bad' }, what, h('p', { class: 'row' }, button(mine ? 'Go on with this text' : 'Go on with mine', on), button(mine ? 'Show what is live' : 'Throw mine away', dropDraft))));
    }
    if (r.code === 'text') return fill(wrongs, h('div', { class: 'box bad' }, ...[...new Set((r.issues ?? []).map((i) => WRONG[String(i.at[0])] ?? 'Something in the text can’t be used.'))].map((t) => h('p', {}, t))));
    if (r.code !== 'ok') return fill(wrongs, h('div', { class: 'box bad' }, trouble(r)));
    if (editor !== me) return; // another page is open already, and somebody may be typing there
    nothingOpen();
    await show();
  }
  async function dropDraft() {
    clearTimeout(timer);
    unsaved = false;
    await settled();
    const r = await ask('forget', { page: id });
    if (r.code !== 'ok') {
      unsaved = true;
      return say(trouble(r));
    }
    if (editor !== me) return;
    nothingOpen();
    await show();
  }
  function drawFoot() {
    const v = w.verdict;
    const ready = w.changed && !w.lost && !!v && (v.ok || w.ticked) && !!all.company && !!(w.file || page().file);
    const b = button('Publish', publish, 'btn go');
    b.disabled = !ready;
    fill(foot, h('p', { class: 'row' }, b, w.changed && twice('draft', 'Throw the draft away', 'What you changed is lost.', dropDraft, 'link'), saving),
      !ready && w.changed && h('p', { class: 'soft' }, !all.company ? 'Write down your company first, under Pages.' : w.lost ? 'Look at the locked data above first.' : !(w.file || page().file) ? 'This page needs locked data before it can go live.' : v && !v.ok ? 'Look at the note above first.' : ''),
      page().state === 'stopped' && w.changed && h('p', { class: 'soft' }, w.file ? 'Publishing the new data starts selling again.' : 'Selling stays stopped when only the text changes.'));
  }

  // Everything around it
  const top = h('div');
  function drawTop() {
    const p = page();
    const order = (what: 'stop' | 'start' | 'down') => async () => {
      const r = await ask(what, { page: id });
      await news();
      if (r.code === 'trying') say('It is being taken off sale. That can take some seconds.');
      else if (r.code !== 'ok') say(trouble(r));
      else say();
      drawTop();
      drawLocked();
    };
    const does = p.state !== 'draft' && p.state !== 'down';
    fill(top, head(p.title, [h('p', {}, tag(p), ' ', h('span', { class: 'soft' }, whyOf(p))), h('p', { class: 'soft' }, does ? h('a', { href: `https://${settings.address}${p.path}`, target: '_blank', rel: 'noopener' }, `${settings.address}${p.path}`) : `${settings.address}${p.path}`, p.price ? `. ${showMoney(BigInt(p.price))} for each opening, set in your AXP account.` : '')],
      [...(p.now ? [link('History', `history/${id}`)] : []), ...(does ? [...(p.why === 'removed' ? [] : [p.state === 'stopped' ? button('Sell again', order('start')) : button('Stop selling', order('stop'))]), twice('down', 'Take the page down', 'Nobody sees it any more. Publishing brings it back.', order('down'), 'link')] : [])], link('Pages', 'pages')));
  }
  const view = h('iframe', { sandbox: '', title: 'Preview' });
  let last = '';
  function drawPreview() {
    // No way out of the preview: its links would open inside the small frame.
    const next = frontHtml(frontOf(w.draft, from())).replace(/ href="[^"]*"/g, '');
    if (next !== last) view.srcdoc = last = next;
  }
  drawTop();
  drawLocked();
  drawPreview();
  drawFoot();
  if (w.changed) void check();
  const left = h('div', {}, free, data, checkBox, wrongs, foot);
  const open = () => { editor = me; onNews = drawTop; onLeave = leaving; unsavedHere = () => unsaved || !!running; onBack = () => void (unsaved && soon()); };
  return Object.assign([top, h('div', { class: 'two' }, left, h('aside', {}, h('h2', {}, 'As visitors see it'), view, h('p', { class: 'soft' }, 'When a sponsor pays, AXP adds the offer.')))], { open });
} // biome-ignore format: long lines

async function history(id: string | undefined) {
  const body = h('tbody');
  const more = h('p');
  const wrong = h('div', { role: 'alert' });
  const name = (page: string) => all.pages.find((p) => p.id === page)?.title ?? '';
  const sold = (page: string) => !['stopping', 'stopped', 'down'].includes(all.pages.find((p) => p.id === page)?.state ?? '');
  const what = (e: Entry) => {
    const check = e.check === 'anyway' ? ', published anyway' : e.check === 'unchecked' ? ', not checked' : '';
    return {
      taken_over: 'Took over from the axp command', company: `Changed company or website${e.was ? `. Before: ${e.was.name}, ${e.was.url}` : ''}`, stopped: 'Stopped selling', started: 'Selling again', down: 'Took the page down',
      deleted: `Deleted ${e.file}`, undeleted: `Took back ${e.file}`, back: `Put back the version of ${when(e.of ?? 0)}`, removed: `Removed the source ${e.file} and its key`, published: `${e.newFile ? (e.live ? `Live data from ${e.file}` : `New data: ${e.file}`) : 'Changed the free page'}${check}`,
    }[e.what] ?? e.what;
  };
  const row = (e: Entry) => h('tr', {}, h('td', {}, when(e.at)), h('td', {}, who(e.by)), !id && h('td', {}, name(e.page)), h('td', {}, what(e)), h('td', {}, e.rows ?? ''),
    h('td', { class: e.now ? 'one' : '' }, e.now ? 'Now' : e.kept && twice(`back/${e.page}/${e.version}`, 'Put this back', `It takes the place of what is there now.${sold(e.page) ? '' : ' Selling stays stopped.'}`, async () => {
      const r = await ask<{ by?: string }>('back', { page: e.page, version: e.version, base: all.pages.find((p) => p.id === e.page)?.now });
      if (r.code === 'ok') return go(`edit/${e.page}`);
      fill(wrong, h('div', { class: 'box bad' }, r.code === 'other_version' ? `${who(r.by)} published in the meantime. Load this page again.` : trouble(r)));
    }, 'link')));
  const load = async (before?: number): Promise<void> => {
    const said = await ask<{ entries: Entry[]; more?: number }>('history', { page: id, before });
    if (said.code !== 'ok') return fill(wrong, trouble(said));
    body.append(...said.entries.map(row));
    fill(more, said.more !== undefined && button('Show older ones', () => load(said.more)));
  };
  await load();
  return [
    head('History', [], [], id ? link(name(id), `edit/${id}`) : undefined), wrong,
    body.children.length ? h('div', { class: 'list' }, h('table', {}, h('thead', {}, h('tr', {}, ...['When', 'Who', ...(id ? [] : ['Page']), 'What', 'Locked rows', ''].map((t) => h('th', { scope: 'col' }, t)))), body)) : h('div', { class: 'box info' }, 'Nothing has happened yet.'),
    more, h('p', { class: 'soft' }, 'Times are those of your computer. What was live for more than a day is kept for 90 days after it was replaced, everything else for 7. Putting a version back makes a new one. Who did what is kept for a year.'),
  ];
} // biome-ignore format: long lines

async function settingsScreen() {
  const line = (label: string, value: string, more?: string) => [h('dt', {}, label), h('dd', {}, value, more && h('div', { class: 'soft' }, more))];
  return [
    head('Settings', [h('p', { class: 'soft' }, withPasskeys ? 'Wallet and lowest price were set at the install and are only to read.' : 'Only to read. Wallet and lowest price are changed in your repository, people in Cloudflare.')]),
    h('section', { class: 'card' }, h('dl', {},
      ...line('You are paid to', settings.payTo, `Compare it with the wallet itself. If it is not yours, stop selling now${withPasskeys ? '.' : ' and look who changed your repository.'}`),
      ...line('Lowest price', /^\d+$/.test(settings.lowestPrice) ? showMoney(BigInt(settings.lowestPrice)) : 'Not set'),
      ...line('Address of your pages', settings.address), ...line('Site number at AXP', settings.siteId),
      ...(withPasskeys ? [] : line('May sign in', settings.people.join(', '), 'They must also be allowed in Cloudflare Access.')), ...line('Signed in', who(settings.who), withPasskeys ? 'One person for now. Several devices are fine.' : undefined))),
    withPasskeys && (await devices(button, field, twice, day, who(settings.who))),
  ];
} // biome-ignore format: long lines

// --- begin
addEventListener('hashchange', () => void run(undefined, show));
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !banner.contains(SIGN_IN[1] as Node)) return;
  // Still not signed in: the bar stays, and the next look asks again.
  news().then((ok) => {
    if (!ok) return;
    onNews();
    onBack();
  }, () => {}); // biome-ignore format: one thing
});
addEventListener('beforeunload', (e) => {
  if (unsavedHere()) e.preventDefault();
});
const app = document.getElementById('app') as HTMLElement;
const endSession = async () => {
  await onLeave();
  await signOut();
  location.reload();
};
void run(undefined, async () => {
  if (withPasskeys) await signIn(app, button);
  app.replaceWith(banner, h('div', { class: 'app' }, nav, main));
  const said = await ask<Settings>('settings');
  if (said.code !== 'ok') return fill(main, h('p', {}, trouble(said)));
  settings = said;
  await show();
});
