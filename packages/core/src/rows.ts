// The rows of a piece of data, and which of them stand on a page. No Node and no large parts in here: it also runs in the browser of the person who
// publishes.

import type { FrontPage } from './front.ts';

export const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
export interface Item {
  /** What the row is about, in lower case. */
  label: string;
  numbers: string[];
}
/** Reads the visible text and the table rows of an HTML page. The command and the browser each have their own way. */
export type ReadHtml = (html: string) => { rows: string[][]; text: string };

/** Characters between a label and its number. */
const NEAR = 300;
/** One way to write a number: 1,234,567 and 1.234.567 and 12,34,567 become 1234567, and 89,50 becomes 89.50. */
const flat = (s: string) =>
  s.replace(/(?<![\d.,])\d{1,3}(?:([.,])(?:\d{2,3}\1)*\d{3})(?!\d)/g, (n) => n.replace(/[.,]/g, '')).replace(/(\d),(?=\d)/g, '$1.');
/** 1 234 567 and 1'234'567 are one number too. But 42 100 may also be two, so with spaces both readings are looked at. */
const together = (s: string) =>
  s.replace(/(?<![\d.,])\d{1,3}(?:([ '’\u00a0\u2009\u202f])\d{3})(?:\1\d{3})*(?!\d)/g, (n) => n.replace(/\D/g, ''));
const numbersIn = (cells: string[]) => {
  // A cell that is nothing but one such number, perhaps with its currency, is that number.
  const read = cells.map((c) => (/^[^\d]*\d{1,3}(?:[ '’\u00a0\u2009\u202f]\d{3})+(?:[.,]\d+)?[^\d]*$/.test(c) ? together(c) : c));
  return [...new Set(flat(read.join(' ')).match(/\d+(?:\.\d+)?/g) ?? [])].filter((n) => n.length > 1);
};
const hasNumber = (text: string, n: string) => new RegExp(`(^|[^\\d.])${n.replace('.', '\\.')}(?![\\d]|\\.\\d)`).test(text);

/** One line of a CSV file, with quoted cells. */
function cells(line: string, between: string): string[] {
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quoted && c === '"' && line[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (c === '"') quoted = !quoted;
    else if (c === between && !quoted) {
      out.push(cell);
      cell = '';
    } else cell += c;
  }
  return [...out, cell].map(tidy);
}
/** Much of Europe writes ";" between the cells, and some programs a tab. Whatever stands most often in the first line is it. */
export function csvRows(body: string): string[][] {
  const lines = body.split(/\r?\n/);
  const first = (lines[0] ?? '').replace(/"[^"]*"/g, '');
  const between = [',', ';', '\t'].reduce((best, c) => (first.split(c).length > first.split(best).length ? c : best));
  return lines.map((l) => cells(l, between));
}
/** Every row in a JSON value: each object or list that holds plain values directly. `seen`: the lists that count by themselves already. */
function jsonRows(v: unknown, seen = new Set<string>()): string[][] {
  if (v === null || typeof v !== 'object') return [];
  const isPlain = (x: unknown) => x !== null && typeof x !== 'object';
  const plain = Object.entries(v).filter(([, x]) => isPlain(x)).map(([key, x]) => [key, tidy(String(x))]); // biome-ignore format: one line
  // {"name": "Acme", "years": [2024, 2025]}: the years are Acme's, and no row of their own that would stand wherever somebody writes of these years.
  const lists = plain.some(([, x]) => /\p{L}{2}/u.test(x as string)) ? Object.entries(v).filter(([, x]) => Array.isArray(x) && x.length && x.every(isPlain)) : []; // biome-ignore format: one line
  const values = Object.values(v).filter((x) => !lists.some(([, l]) => l === x));
  plain.push(...lists.flatMap(([key, l]) => (l as unknown[]).map((x) => [key, tidy(String(x))])));
  // A longer list can be given away without the name beside it, so it counts by itself too. Once only: years that every record repeats say nothing about one of them.
  const alone = lists.map(([, l]) => (l as unknown[]).map((x) => tidy(String(x)))).filter((l) => {
    const says = l.some((c) => c.length >= SENTENCE) || (l.length >= 3 && l.some((c) => /\d/.test(c)));
    return says && !seen.has(JSON.stringify(l)) && seen.add(JSON.stringify(l));
  }); // biome-ignore format: one thing
  // {"name": "Acme", "price": 42} is one row. {"Acme": 42, "Orbit": 37} is a row for each, and the keys are the names.
  const named = Array.isArray(v) || plain.some(([, x]) => /\p{L}{2}/u.test(x as string));
  return [...(named ? [plain.map(([, x]) => x as string)] : plain), ...alone, ...values.flatMap((x) => jsonRows(x, seen))];
}

/** What is in the data, row by row. */
export function rowsOf(body: string, type: string, o: { html: ReadHtml; noHeading?: boolean }): string[][] {
  let rows: string[][];
  if (/json/.test(type)) rows = jsonRows(JSON.parse(body));
  else if (/html/.test(type)) {
    const page = o.html(body);
    rows = page.rows.length ? page.rows : [[page.text]];
  } else if (/csv/.test(type))
    rows = csvRows(body).slice(o.noHeading ? 0 : 1); // the first line names the columns
  else rows = body.split(/\r?\n/).map((l) => (l.includes('|') ? l.split('|').map(tidy) : [tidy(l)]));
  return rows;
}
/** The name of a row: its first cell with words in it. */
const labelOf = (row: string[]) => row.find((c) => /\p{L}/u.test(c) && c.length >= 3)?.toLowerCase();
/** Rows such as "2026-02-01, 500". Without a name nobody can look for them on a website, but they can be compared with a page we know. */
export const nameless = (rows: string[][]) => rows.map((r) => r.filter(Boolean)).filter((r) => !labelOf(r) && r.some((c) => /\d/.test(c)));
/** Rows such as "3, 5". Two small numbers stand together in many a sentence, and in many rows. */
const slight = (row: string[]) => row.every((c) => /^\d{1,2}$/.test(c));
/** For each row the lines of the page in which it stands, cell for cell. */
function linesOf(rows: string[][], lines: string[]): number[][] {
  const parts = (s: string) =>
    s
      .toLowerCase()
      .split(/[\s|;,]+/)
      .filter(Boolean);
  const one = (cell: string) => flat(together(cell.toLowerCase())).replace(/\s+/g, '');
  const where = new Map<string, Set<number>>();
  lines.forEach((line, i) => {
    for (const part of [...parts(line), ...parts(flat(together(line)))]) where.set(part, (where.get(part) ?? new Set()).add(i));
  });
  // A cell such as "2026-02-01 10:00" or "€ 500" stands in a line when all its parts do.
  const all = (words: string[]) => [...(where.get(words[0] as string) ?? [])].filter((i) => words.every((w) => where.get(w)?.has(i)));
  const at = (cell: string) => new Set([[one(cell)], parts(cell), parts(flat(together(cell)))].filter((w) => w.length).flatMap(all));
  return rows.map(([first = '', ...rest]) => {
    const others = rest.map(at);
    return [...at(first)].filter((i) => others.every((o) => o.has(i)));
  });
}
export function itemsOfRows(rows: string[][]): Item[] {
  const items = new Map<string, Item>();
  for (const row of rows) {
    const full = row.filter(Boolean);
    const label = labelOf(full);
    if (!label) continue;
    const rest = full.filter((c) => c.toLowerCase() !== label);
    const item = { label: label.slice(0, 200), numbers: numbersIn(rest) };
    items.set(JSON.stringify(item), item);
  }
  return [...items.values()];
}

/** A row with no numbers is looked for only when it is a whole sentence. */
export const SENTENCE = 40;
export const ready = (text: string) => {
  const plain = flat(text.toLowerCase());
  const joined = flat(together(text.toLowerCase()));
  return joined === plain ? plain : `${plain}\n${joined}`;
};
/** The label with one of the row's numbers close by, or with all of them (`whole`): in a table where each name stands many times, one number such as the year proves nothing. */
export function stands(hay: string, item: Item, whole = false): boolean {
  const label = flat(item.label);
  if (!item.numbers.length) return label.length >= SENTENCE && hay.includes(label);
  for (let at = hay.indexOf(label); at >= 0; at = hay.indexOf(label, at + 1)) {
    const around = `${hay.slice(Math.max(0, at - NEAR), at)} ${hay.slice(at + label.length, at + label.length + NEAR)}`;
    const near = (n: string) => hasNumber(around, n);
    if (whole ? item.numbers.every(near) : item.numbers.some(near)) return true;
  }
  return false;
}

/** Everything a reader sees on this free page. */
const wordsOf = (p: FrontPage) =>
  tidy(
    [
      p.from.name,
      p.title,
      ...p.text,
      p.sample?.caption ?? '',
      ...(p.sample?.head ?? []),
      ...(p.sample?.rows.flat() ?? []),
      ...p.notes,
    ].join(' '),
  );
export interface Free {
  /** Rows with something in them that can be compared. */
  total: number;
  /** How many of them stand in full on a free page. */
  count: number;
  /** Which ones, and on which page. */
  rows: { label: string; path: string }[];
  /** Rows too short to look for in running text. A person has to look. */
  short: string[];
  /** Rows with a name that are in no sample, for a look at the rest of the website. */
  rest: Item[];
}
/**
 * The locked rows of one page against all free pages, because the rows of one page can stand on another. `pause` lets a browser breathe between pages.
 */
export async function freeRows(
  rows: string[][],
  pages: { path: string; front: FrontPage }[],
  pause?: () => Promise<unknown>,
): Promise<Free> {
  const [items, unnamed] = [itemsOfRows(rows), nameless(rows)];
  const strong = unnamed.filter((r) => !slight(r));
  /** Each slight row once, with how often the data has it and no line has given it away yet. */
  const often = new Map<string, { row: string[]; left: number }>();
  for (const row of unnamed.filter(slight)) often.set(JSON.stringify(row), { row, left: (often.get(JSON.stringify(row))?.left ?? 0) + 1 });
  const few = [...often.values()];
  let slightly = 0;
  // Only a row that is in a sample exactly so is meant to be free. Another row with the same name is not.
  const key = ({ label, numbers }: Item) => JSON.stringify([label, numbers]);
  const mine = new Map(items.map((i) => [key(i), i]));
  const sample = new Set<string>();
  const free = new Map<string, { label: string; path: string }>();
  const add = (k: string, label: string, path: string) => free.has(k) || free.set(k, { label, path });
  for (const { path, front } of pages) {
    const cells = front.sample?.rows ?? [];
    for (const i of itemsOfRows(cells)) {
      sample.add(key(i));
      if (mine.has(key(i))) add(key(i), i.label, path);
    }
    const lines = [...cells.map((r) => r.join(' ')), ...[front.title, ...front.text, ...front.notes].flatMap((t) => t.split('\n'))];
    linesOf(strong, lines).forEach((where, i) => {
      const r = strong[i] as string[];
      if (where.length) add(JSON.stringify(r), r.join(' '), path);
    });
    // Each line gives away only as many slight rows as there is room for in it. "3 shops, 5 days" is one row "3, 5", however often the data has it.
    // A number that several rows share may stand there once, so another row needs room only for what is new in it, and for one number at least.
    const room = lines.map((l) => ({ left: l.match(/\d+/g)?.length ?? 0, used: new Set<string>() }));
    linesOf(few.map((f) => f.row), lines).forEach((where, i) => {
      const f = few[i] as (typeof few)[number];
      for (const at of where) {
        const r = room[at] as (typeof room)[number];
        const first = Math.max(1, new Set(f.row.filter((c) => !r.used.has(c))).size);
        if (!f.left || r.left < first) continue;
        const n = Math.min(f.left, 1 + Math.floor((r.left - first) / f.row.length));
        r.left -= first + (n - 1) * f.row.length;
        for (const c of f.row) r.used.add(c);
        f.left -= n;
        slightly += n;
        add(JSON.stringify(f.row), f.row.join(' '), path);
      }
    }); // biome-ignore format: one loop
    const words = ready(wordsOf(front));
    for (const [k, i] of mine) if (!free.has(k) && stands(words, i, true)) add(k, i.label, path);
    await pause?.();
  }
  return {
    total: items.length + unnamed.length,
    // Counted by row and not by what is in it: the same nameless row twice in the data is two rows.
    count: items.filter((i) => free.has(key(i))).length + strong.filter((r) => free.has(JSON.stringify(r))).length + slightly,
    rows: [...free.values()],
    short: items.filter((i) => !i.numbers.length && i.label.length < SENTENCE && !free.has(key(i))).map((i) => i.label),
    rest: items.filter((i) => !sample.has(key(i))),
  };
}
/** More than this share of the rows for free is probably a mistake. */
export const FREE = 0.2;
export interface Share {
  free: number;
  total: number;
}
/** Too much for free, and more than the person has published before. A page that was fine stays fine when new numbers come. */
export const tooFree = (now: Share, last?: Share) =>
  now.free > now.total * FREE && !(last?.total && now.free * last.total <= last.free * now.total);
