// What a person types into the data page, and the free page made of it. No checks and no large parts in here: it also runs in their browser.
// `frontPage` in front.ts decides what may stand on the page.

import type { FrontPage } from './front.ts';
import { csvRows } from './rows.ts';

export interface Draft {
  title: string;
  /** Paragraphs, with an empty line between them. */
  text: string;
  /** One in each line. */
  notes: string;
  caption: string;
  /** The free sample rows. No heading means no table. */
  head: string[];
  rows: string[][];
}
export interface Company {
  name: string;
  url: string;
}
export const NO_DRAFT: Draft = { title: '', text: '', notes: '', caption: '', head: [], rows: [] };

const parts = (s: string, between: RegExp) =>
  s
    .replace(/\r\n?/g, '\n')
    .split(between)
    .map((x) => x.trim())
    .filter(Boolean);
export function frontOf(d: Draft, from: Company): FrontPage {
  const { title, caption, head, rows } = d;
  return {
    title,
    from,
    text: parts(d.text, /\n[ \t]*\n+/),
    ...(head.length || rows.length ? { sample: { ...(caption.trim() ? { caption } : {}), head, rows } } : {}),
    notes: parts(d.notes, /\n/),
  };
}
export const draftOf = (p: FrontPage): Draft => ({
  title: p.title,
  text: p.text.join('\n\n'),
  notes: p.notes.join('\n'),
  caption: p.sample?.caption ?? '',
  head: p.sample?.head ?? [],
  rows: p.sample?.rows ?? [],
});

/** Cells copied out of a spreadsheet: a tab between them, and quotes around a cell with a line break in it. Every row gets the same width. */
export function pasted(text: string): string[][] {
  const body = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!body.trim()) return [];
  let rows: string[][] = [['']];
  if (body.includes('\t')) {
    let quoted = false;
    for (let i = 0; i < body.length; i++) {
      const c = body[i] as string;
      const row = rows.at(-1) as string[];
      const cell = row.at(-1) as string;
      if (quoted && c === '"' && body[i + 1] === '"') i++;
      else if (c === '"' && (quoted || !cell)) {
        quoted = !quoted;
        continue;
      }
      if (c === '\t' && !quoted) row.push('');
      else if (c === '\n' && !quoted) rows.push(['']);
      else row[row.length - 1] = cell + c;
    }
  } else rows = csvRows(body);
  rows = rows.map((r) => r.map((c) => c.replace(/\s+/g, ' ').trim())).filter((r) => r.some(Boolean));
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array(width - r.length).fill('')]);
}
/** Pasted cells as a file that can be sold. */
export const csvOf = (rows: string[][]) =>
  `${rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(',')).join('\n')}\n`;
