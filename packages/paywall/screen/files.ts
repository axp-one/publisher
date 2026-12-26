// Reads a file that the person chose, on their own computer.
export interface Chosen {
  name: string;
  type: string;
  text: string;
  /** Not written in the usual letters (UTF-8). We guessed the Windows way, and a person has to look. */
  guessed: boolean;
}
const TYPES: Record<string, string> = {
  csv: 'text/csv', tsv: 'text/csv', json: 'application/json', txt: 'text/plain', md: 'text/markdown', html: 'text/html', htm: 'text/html',
}; // biome-ignore format: one list
export const LARGEST = 2_000_000;
export class NotUsable extends Error {}

export function lettersOf(bytes: Uint8Array): { text: string; guessed: boolean } {
  const [a, b] = bytes;
  const as = (set: string, strict = false) => new TextDecoder(set, { fatal: strict }).decode(bytes);
  if (a === 0xff && b === 0xfe) return { text: as('utf-16le'), guessed: false };
  if (a === 0xfe && b === 0xff) return { text: as('utf-16be'), guessed: false };
  try {
    return { text: as('utf-8', true), guessed: false };
  } catch {
    return { text: as('windows-1252'), guessed: true };
  }
}
export function read(name: string, bytes: Uint8Array): Chosen {
  const type = TYPES[name.split('.').pop()?.toLowerCase() ?? ''];
  if (/\.(xlsx?|ods|numbers)$/i.test(name)) throw new NotUsable('A spreadsheet can’t be read here. In your spreadsheet program choose “Save as” and then CSV, or copy the cells and paste them.');
  if (!type) throw new NotUsable('This kind of file can’t be used. Use CSV, JSON, text, Markdown or HTML.');
  if (bytes.length > LARGEST) throw new NotUsable('This file is larger than 2 MB, and that is the limit here. Leave out columns nobody needs, or split it over two pages.');
  const { text, guessed } = lettersOf(bytes);
  if (!text.trim()) throw new NotUsable('This file is empty.');
  if (text.includes('\0')) throw new NotUsable('This is not a text file.');
  if (type === 'application/json')
    try {
      JSON.parse(text);
    } catch {
      throw new NotUsable('This JSON file has a mistake in it, so programs can’t read it.'); // the browser's own words would quote the file
    }
  if (new TextEncoder().encode(text).length > LARGEST) throw new NotUsable('With its special letters written the usual way, this file is larger than 2 MB.');
  return { name: name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').slice(-200) || 'data', type, text, guessed };
} // biome-ignore format: long lines
