import { ANSWER_STYLE, credit, creditHtml, esc } from './offer.ts';

// The pages that both AXP and a publisher's own program answer an opened link with. One place for both, so that a reader can't tell which wrote it.
export interface Page {
  body: string | Uint8Array;
  type: string;
}
export const shell = (title: string, body: string): { body: string; type: string } => ({
  type: 'text/html; charset=utf-8',
  body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${ANSWER_STYLE}</style></head><body><h1>${esc(title)}</h1>\n${body}\n</body></html>`,
});
export const anchor = (address: string, text = address) => `<a rel="nofollow" href="${esc(address)}">${esc(text)}</a>`;

export const LONG = 1_000_000;
/** Between tags only these three mean anything, and quotes stay readable. */
const inPre = (text: string) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] as string);
/** In the letter set the publisher named, if it is one we know. */
function decode(body: Uint8Array, charset = 'utf-8'): string {
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}
const plain = (type: string) => type.split(';')[0]?.trim().toLowerCase() ?? '';
const isText = (type: string) => /^text\/|^application\/(json|xml|x-ndjson|yaml)$|\+(json|xml)$/.test(plain(type));
/** Data that can stand on a page of its own size, with who paid above it. Not a file, and not a very long text. */
export const fitsOnPage = (type: string, size: number) => isText(type) && size <= LONG;
/** The data, with who paid above it and nothing else about the sponsor. */
export function dataAnswer(
  o: { title: string; advertiserName: string; landingUrl: string | null },
  got: { body: Uint8Array; type: string; disclosure: string },
  receipt: string,
): Page {
  const type = plain(got.type);
  if (!isText(type)) return { body: got.body, type: got.type }; // a file: the install command warns that nothing can be written on it
  const text = decode(got.body, /charset="?([^";\s]+)/i.exec(got.type)?.[1]);
  // Signs such as & take more room once they are written as HTML, and a site takes 25 MB at most. So a long text goes as it is.
  if (got.body.length > LONG && type !== 'text/html')
    return { body: `${credit(o)} ${got.disclosure} Receipt: ${receipt}\n\n${text}`, type: 'text/plain; charset=utf-8' };
  return shell(
    o.title,
    `<p><strong>${creditHtml(o)}</strong> ${esc(got.disclosure)} Receipt: ${anchor(receipt)}</p>\n${type === 'text/html' ? `<main>${text}</main>` : `<pre>${inPre(text)}</pre>`}`,
  );
}
/** `address`: where this open can be asked for again. */
export const confirmingAnswer = (o: { title: string; advertiserName: string }, address: string) =>
  shell(
    'The payment is being confirmed',
    `<p>${esc(o.advertiserName)} is paying for “${esc(o.title)}”. The payment is not confirmed yet. Nobody will be charged twice.</p>\n<p>The data will be here in a few seconds: ${anchor(address)}</p>`,
  );
