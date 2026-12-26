// What the person's browser works out by itself: which files it takes, how it reads them, and what it says before something goes live.

import { csvOf, draftOf, type FrontPage, freeRows, frontOf, frontPage, NO_DRAFT, pasted, rowsOf, tooFree } from '@axp/core';
import { describe, expect, test } from 'vitest';
import { compared, counted, notCompared } from '../packages/paywall/screen/check.ts';
import { lettersOf, read } from '../packages/paywall/screen/files.ts';

const utf8 = (s: string) => new TextEncoder().encode(s);
const none = { html: () => ({ rows: [], text: '' }) };

describe('files', () => {
  test('letters: the usual way, both ways of Excel with a mark, and the Windows way as a guess', () => {
    expect(lettersOf(utf8('\ufeffMünchen'))).toEqual({ text: 'München', guessed: false });
    const wide = (big: boolean) => {
      const out = [big ? 0xfe : 0xff, big ? 0xff : 0xfe];
      for (const c of 'Zürich')
        out.push(...(big ? [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255] : [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8]));
      return new Uint8Array(out);
    };
    expect([lettersOf(wide(false)), lettersOf(wide(true))]).toEqual([1, 2].map(() => ({ text: 'Zürich', guessed: false })));
    expect(lettersOf(new Uint8Array([0x4d, 0xfc, 0x6e, 0x20, 0x80]))).toEqual({ text: 'Mün €', guessed: true });
  });
  test('what can’t be used says why, and never quotes the file', () => {
    const wrong: [string, Uint8Array, string][] = [
      ['prices.xlsx', utf8('PK'), 'Save as'],
      ['prices.pdf', utf8('x'), 'kind of file'],
      ['prices', utf8('x'), 'kind of file'],
      ['a.csv', utf8(' \n'), 'empty'],
      ['a.csv', utf8('a\0b'), 'not a text file'],
      ['a.csv', utf8('x'.repeat(2_000_001)), '2 MB'],
      ['a.json', utf8('{"secret": 77123'), 'mistake'],
      ['a.csv', new Uint8Array(1_500_000).fill(0xe9), '2 MB'],
    ];
    for (const [name, body, why] of wrong) {
      expect(() => read(name, body)).toThrow(why);
      expect(() => read(name, body)).not.toThrow('77123');
    }
    expect(read('My\u202ePrices.TSV', utf8('a\tb'))).toMatchObject({ name: 'MyPrices.TSV', type: 'text/csv' });
  });
  test('pasted cells: tabs, quotes, line breaks in a cell, rows of different width', () => {
    expect(pasted('Name\tPrice\r\n"A ""big""\nchair"\t12\r\nLamp\r\n\r\n')).toEqual([
      ['Name', 'Price'],
      ['A "big" chair', '12'],
      ['Lamp', ''],
    ]);
    expect(pasted('6" pipe\t4\n')).toEqual([['6" pipe', '4']]);
    expect(pasted('a,b\n"c,d",e')).toEqual([
      ['a', 'b'],
      ['c,d', 'e'],
    ]);
    expect(pasted('  \n')).toEqual([]);
    const cells = [
      ['Name', 'Note'],
      ['Chair, red', 'said "yes"'],
    ];
    expect(rowsOf(csvOf(cells), 'text/csv', { ...none, noHeading: true }).slice(0, 2)).toEqual(cells);
  });
  test('without a heading the first line counts as data', () => {
    expect(rowsOf('Chair,1234\nLamp,5678', 'text/csv', none)).toEqual([['Lamp', '5678']]);
    expect(rowsOf('Chair,1234\nLamp,5678', 'text/csv', { ...none, noHeading: true })).toHaveLength(2);
  });
});
test('a draft becomes the page and comes back the same', () => {
  const page: FrontPage = {
    title: 'Prices',
    from: { name: 'Acme', url: 'https://acme.example/' },
    text: ['One.\nStill one.', 'Two.'],
    notes: ['First', 'Second'],
    sample: { caption: 'Two of 40', head: ['a', 'b'], rows: [['1', '2']] },
  };
  expect(frontPage.parse(frontOf(draftOf(page), page.from))).toEqual(page);
  expect(frontPage.safeParse(frontOf({ ...NO_DRAFT, title: 'x' }, page.from)).success).toBe(false);
  // A heading without rows is a mistake that is said, not a table that disappears.
  expect(frontPage.safeParse(frontOf({ ...NO_DRAFT, title: 'x', text: 'y', head: ['a'] }, page.from)).success).toBe(false);
});

describe('before it goes live', () => {
  const free = (count: number, total = 100) => ({ count, total, rows: Array.from({ length: count }, (_, i) => ({ label: `row ${i}`, path: '/a' })), short: [], rest: [] });
  test('a fifth is fine, more is not, and a page that was fine stays fine', () => {
    expect(compared(free(20))).toMatchObject({ ok: true, check: 'compared', share: { free: 20, total: 100 } });
    expect(compared(free(21))).toMatchObject({ ok: false, check: 'anyway', tick: 'Publish it anyway' });
    expect(compared(free(21)).text).toContain('They are “row 0”, “row 1”, “row 2”, “row 3” and 17 more, on /a');
    // Counted in an earlier visit: the number is known, the rows are not.
    expect(compared({ total: 100, count: 5, rows: [], short: [], rest: [] }).text).toBe('5 of 100 locked rows stand on your free pages.');
    expect(notCompared('new.csv')).toMatchObject({ ok: false, check: 'unchecked', tick: 'Publish without checking' });
    expect(compared(free(42, 200), { free: 21, total: 100 }).ok).toBe(true);
    expect(compared(free(43, 200), { free: 21, total: 100 }).ok).toBe(false);
    expect(compared(free(30), { free: 0, total: 0 }).ok).toBe(false);
    expect(tooFree({ free: 1, total: 4 })).toBe(true);
  });
  test('no rows found stops; short rows go on and are named', () => {
    expect(compared(free(0, 0))).toMatchObject({ ok: false, check: 'unchecked' });
    expect(compared(free(0, 0)).share).toBeUndefined();
    expect(compared({ ...free(0), short: ['lamp', 'chair'] })).toMatchObject({ ok: true });
    expect(compared({ ...free(0), short: ['lamp', 'chair'] }).text).toContain('“lamp”');
  });
  test('without the file: only a longer sample that is more than a fifth stops', () => {
    const page = (n: number) => (n ? { sample: { head: ['a'], rows: Array.from({ length: n }, () => ['x']) } } : {});
    expect(counted(page(5), page(5), 10)).toMatchObject({ ok: true, check: 'counted' });
    expect(counted(page(20), page(5), 100).ok).toBe(true);
    expect(counted(page(20), page(5), 100).text).toContain('Your sample has 20 rows now, and your locked file has 100.');
    expect(counted(page(5), page(5), 100).text).toContain('not longer than before');
    expect(counted(page(21), page(5), 100)).toMatchObject({ ok: false, check: 'unchecked' });
    expect(counted(page(21), page(30), 100).ok).toBe(true);
    expect(counted(page(1), undefined, null).ok).toBe(false);
  });
  test('rows are found on every free page, and it lets the browser breathe in between', async () => {
    const page = (rows: string[][]): FrontPage => ({ title: 'T', from: { name: 'Acme', url: 'https://acme.example/' }, text: ['x'], notes: [], sample: { head: ['a', 'b'], rows } });
    let breaths = 0;
    const f = await freeRows([['Chair', '1234'], ['Lamp', '5678'], ['Table', '9999']], [{ path: '/a', front: page([['Chair', '1234']]) }, { path: '/b', front: page([['Lamp', '5678']]) }], async () => { breaths++; });
    expect([f.count, f.total, f.rows, breaths]).toEqual([2, 3, [{ label: 'chair', path: '/a' }, { label: 'lamp', path: '/b' }], 2]);
  });
  test('small numbers in a sentence give away one row, a pasted table all of them', async () => {
    const page = (text: string, rows: string[][] = []) => [{ path: '/a', front: { title: 'T', from: { name: 'Acme', url: 'https://acme.example/' }, text: [text], notes: [], ...(rows.length ? { sample: { head: ['a', 'b'], rows } } : {}) } as FrontPage }];
    const data = [...Array.from({ length: 30 }, () => ['3', '5']), ...Array.from({ length: 70 }, (_, i) => [String(i % 10), String(10 + (i % 7))])];
    const count = async (...a: Parameters<typeof page>) => (await freeRows(data, page(...a))).count;
    expect(await count('We asked 3 shops on 5 days.')).toBe(1);
    expect(await count('Nothing.', [['3', '5'], ['3', '5'], ['1', '11']])).toBe(3);
    // Everything pasted, line by line or in one line.
    expect(await count(data.map((r) => r.join(', ')).join('\n'))).toBe(100);
    expect(await count(data.map((r) => r.join(', ')).join('; '))).toBe(100);
    // Any other row without a name counts as before, each time the data has it.
    expect((await freeRows([['2026-02-01', '5'], ['2026-02-01', '5'], ['2026-02-02', '5']], page('On 2026-02-01 it was 5 again'))).count).toBe(2);
  });
  test('a list inside a record belongs to that record', async () => {
    const data = ['Brazil', 'Peru', 'Kenya', 'India', 'Uganda'].map((country, i) => ({ country, years: [2024, 2025], price: 100 + i }));
    const rows = rowsOf(JSON.stringify(data), 'application/json', { html: () => ({ rows: [], text: '' }) });
    expect(rows.filter((r) => r.length).slice(0, 2)).toEqual([['Brazil', '100', '2024', '2025'], ['Peru', '101', '2024', '2025']]);
    const said = async (text: string) => (await freeRows(rows, [{ path: '/a', front: { title: 'T', from: { name: 'Acme', url: 'https://acme.example/' }, text: [text], notes: [] } }])).count;
    expect(await said('Coffee in 2024 and 2025.')).toBe(0);
    expect(await said('Brazil: 100 in 2024 and 2025.')).toBe(1);
    // Records inside a record, and lists without a name around them, stay rows of their own.
    expect(rowsOf('{"shop":"Acme","sold":[{"what":"Chair","n":12}],"at":[[1,2],[3,4]]}', 'application/json', { html: () => ({ rows: [], text: '' }) }).filter((r) => r.length)).toEqual([['Acme'], ['Chair', '12'], ['1', '2'], ['3', '4']]);
  });
  test('a longer list can be given away without its record, so it counts by itself too', async () => {
    const none = { html: () => ({ rows: [], text: '' }) };
    const stops = async (data: unknown, text: string[]) => {
      const f = await freeRows(rowsOf(JSON.stringify(data), 'application/json', none), [{ path: '/a', front: { title: 'T', from: { name: 'Acme Ltd', url: 'https://acme.example/' }, text, notes: [] } }]);
      return tooFree({ free: f.count, total: f.total });
    };
    const days = ['Acme', 'Orbit', 'Zenith'].map((name, k) => ({ name, daily: Array.from({ length: 90 }, (_, i) => 1000 + k * 500 + i * 3) }));
    expect(await stops(days, days.map((r) => `${r.name}: ${r.daily.join(', ')}`))).toBe(true);
    const findings = ['The plant in Ohio will close in March and move its line to Mexico.', 'Two of the three largest customers have given notice this year.'];
    expect(await stops([{ name: 'Acme', findings }], findings)).toBe(true);
    expect(await stops([{ name: 'Acme', scores: [3, 5, 7] }, { name: 'Orbit', scores: [2, 4, 9] }], ['Acme: 3, 5, 7', 'Orbit: 2, 4, 9'])).toBe(true);
    expect(await stops([{ name: 'Acme', prices: [310, 520, 740] }], ['Our first supplier: 310, 520, 740'])).toBe(true);
    // Years that every record repeats are one list, and say nothing about any of them.
    const years = ['Brazil', 'Peru', 'Kenya', 'India', 'Uganda'].map((country, i) => ({ country, price: 1000 + i, years: [2024, 2025, 2026] }));
    expect(await stops(years, ['Prices in 2024, 2025 and 2026 , each by country.'])).toBe(false);
  });
  test('rows of small numbers that share most of them count, also when the shared ones stand there once', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ['24', '12', '31', '45', '52', String(61 + i)]);
    const f = await freeRows(rows, [{ path: '/a', front: { title: 'T', from: { name: 'Acme', url: 'https://acme.example/' }, text: ['24 12 31 45 52 61, 62, 63, 64, 65'], notes: [] } }]);
    expect([f.count, f.total]).toEqual([5, 5]);
    // Two numbers in a sentence are one row, whichever way round the data has them.
    const two = await freeRows([['3', '5'], ['5', '3']], [{ path: '/a', front: { title: 'T', from: { name: 'Acme', url: 'https://acme.example/' }, text: ['We asked 3 shops on 5 days.'], notes: [] } }]);
    expect([two.count, two.rows.length]).toEqual([1, 1]);
  });
}); // biome-ignore format: long lines
