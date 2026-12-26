// The HTML of the public page. No checks and no large parts in here: the data page shows its preview with it, in a browser.

import type { FrontPage, FrontPages } from './front.ts';
import { ANSWER_STYLE, esc } from './offer.ts';

const document = (title: string, description: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${description && `<meta name="description" content="${esc(description.slice(0, 300))}">`}<style>${ANSWER_STYLE}</style></head><body>${body}</body></html>`;

/** Said when no sponsor pays now, so that nobody takes the sample for everything. */
const LOCKED =
  '<section><h2>The full data</h2><p>There is more data than this page shows. It is locked and cannot be opened right now.</p></section>';

/**
 * The short line right under the heading, the whole offer after everything else. Inside <main>, because many agents
 * are given nothing outside it.
 */
export function frontHtml(p: FrontPage, offer?: { line: string; box: string }): string {
  const row = (cells: string[], tag: 'th' | 'td') => `<tr>${cells.map((c) => `<${tag}>${esc(c)}</${tag}>`).join('')}</tr>`;
  const { sample: s } = p;
  const table =
    s &&
    `<table>${s.caption ? `<caption>${esc(s.caption)}</caption>` : ''}<thead>${row(s.head, 'th')}</thead><tbody>${s.rows.map((r) => row(r, 'td')).join('')}</tbody></table>`;
  const company = `<a href="${esc(p.from.url)}">${esc(p.from.name)}</a>`;
  return document(
    p.title,
    p.text[0] ?? '',
    `<p>${company}</p>
<main><h1>${esc(p.title)}</h1>${offer?.line ?? ''}
${p.text.map((t) => `<p>${esc(t)}</p>`).join('\n')}
${table ?? ''}
${p.notes.length ? `<h2>About this data</h2><ul>${p.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
${offer?.box ?? LOCKED}</main>
<footer><p>Published by ${company}</p></footer>`,
  );
}
/** For the start of an address that has no page there. */
export const frontList = (host: string, pages: FrontPages) =>
  document(
    host,
    '',
    `<main><h1>${esc(host)}</h1><ul>${Object.entries(pages)
      .map(([path, p]) => `<li><a href="${esc(path)}">${esc(p.title)}</a>, by ${esc(p.from.name)}</li>`)
      .join('')}</ul></main>`,
  );
export const frontNone = (title = 'There is no page here', more = '') =>
  document(title, '', `<h1>${esc(title)}</h1><p>${more ? esc(more) : '<a href="/">All pages of this address</a>'}</p>`);

const INSTALLED_STYLE =
  'body{margin:0;padding:32px 24px;background:#fff;color:#0e1220;font:16px/1.5 "Hanken Grotesk",system-ui,sans-serif}main{max-width:440px;margin:0 auto}h1{margin:0 0 8px;font-size:24px;line-height:32px;font-weight:600}p{margin:0 0 16px}.soft{color:#565d73;font-size:14px}';
/**
 * What stands at the address of a program that AXP installed until its owner publishes something. Cloudflare may show it in a frame right after the
 * takeover, so any page may put it into one. Everybody sees it, so it names nobody.
 */
export const INSTALLED_POLICY = `default-src 'none'; style-src 'sha256-6pxjka97h518kynhpilrGZhd5kp6AECrr7DOVP0rSGU='; base-uri 'none'; form-action 'none'; sandbox`;
export const frontInstalled = () =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Installed</title><style>${INSTALLED_STYLE}</style></head><body><main><h1>Installed</h1><p>Close this window and go back to AXP. The next step is waiting there.</p><p class="soft">Nothing is published at this address yet.</p></main></body></html>`;
