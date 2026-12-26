// What the person's browser says before something goes live. Only here are locked rows ever looked at.
import type { FrontPage } from '@axp/core';
import { FREE, type Free, type Share, tooFree } from '@axp/core/rows';

export interface Verdict {
  ok: boolean;
  /** Without colour when nobody really compared anything. */
  mood: 'ok' | 'bad' | 'info';
  text: string;
  /** What has to be ticked to go on in spite of it. */
  tick?: string;
  /** What the history will say. */
  check: 'compared' | 'counted' | 'anyway' | 'unchecked';
  share?: Share;
}
const some = (names: string[]) =>
  `${names
    .slice(0, 4)
    .map((n) => `“${n}”`)
    .join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}`;

/** The chosen file was compared with every free page of this address. */
export function compared(f: Free, last?: Share): Verdict {
  if (!f.total)
    return {
      ok: false, mood: 'bad', check: 'unchecked', tick: 'Publish without checking',
      text: 'We found no rows in this file, so there is nothing to compare. A table should be a CSV file, or JSON with a list in it.',
    }; // biome-ignore format: one answer
  const share = { free: f.count, total: f.total };
  const short = f.short.length ? ` ${f.short.length} rows are too short to look for in the text, for example “${f.short[0]}”. Please look yourself.` : '';
  const elsewhere = [...new Set(f.rows.map((r) => r.path))];
  // Counted in an earlier visit, the rows themselves are not here any more.
  const where = !f.rows.length ? '' : ` ${f.rows.length === 1 ? 'It is' : 'They are'} ${some(f.rows.map((r) => r.label))}, on ${elsewhere.join(' and ')}.`;
  const line = `${f.count} of ${f.total} locked rows ${f.count === 1 ? 'stands' : 'stand'} on your free pages.`;
  if (tooFree(share, last))
    return { ok: false, mood: 'bad', check: 'anyway', tick: 'Publish it anyway', share, text: `${line} Nobody pays for what is free.${where} Take them out, or say that you mean it.${short}` };
  return { ok: true, mood: 'ok', check: 'compared', share, text: `${line}${where}${short}` };
} // biome-ignore format: long lines

/** New data waits, and this text was never compared with it: the file was chosen in an earlier visit. */
export const notCompared = (file: string): Verdict => ({
  ok: false, mood: 'bad', check: 'unchecked', tick: 'Publish without checking',
  text: `“${file}” was not compared with the text as it is now. Choose the file again and your browser compares them. It is not uploaded again.`,
}); // biome-ignore format: one answer

/** Only the text changed, and the file isn't here to compare with. Then two numbers that are no secret have to do. */
export function counted(front: Pick<FrontPage, 'sample'>, before: Pick<FrontPage, 'sample'> | undefined, locked: number | null): Verdict {
  const [now, then] = [front.sample?.rows.length ?? 0, before?.sample?.rows.length ?? 0];
  if (now > then && (locked === null || now > locked * FREE))
    return {
      ok: false, mood: 'bad', check: 'unchecked', tick: 'Publish without checking',
      text: `Your sample has ${now} rows now${locked === null ? '' : `, and your locked file has ${locked}`}. Choose the file again and your browser compares them. It is not uploaded again.`,
    }; // biome-ignore format: one answer
  const size = now > then ? `Your sample has ${now} rows now, and your locked file has ${locked}.` : 'Your sample is not longer than before.';
  return { ok: true, mood: 'info', check: 'counted', text: `${size} To compare the text with the locked rows too, choose the file again. It is not uploaded again.` };
} // biome-ignore format: long lines

/** There is no file to compare: the browser never sees live data. Nothing to tick, because nobody can do better here. */
export const liveData: Verdict = {
  ok: true, mood: 'info', check: 'unchecked',
  text: 'Live data can’t be compared with your free text. Look yourself that the text gives nothing away.',
}; // biome-ignore format: one answer
