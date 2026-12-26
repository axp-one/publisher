// Has the publisher taken the account over? The program holds the key that AXP installed it with and asks Cloudflare itself whether that key is
// dead. Cloudflare says 200 before the takeover and 401 after it.
export interface Taken {
  /** `new`: the key has never worked yet. `waiting`: it worked. `taken` is final. */
  state: 'new' | 'waiting' | 'taken';
  refused: number;
}
export const NOBODY: Taken = { state: 'new', refused: 0 };
/** Between two questions, however many people ask us. */
export const APART = 5_000;
const NEAR_THE_END = 2 * 60_000;
const AFTER_THE_END = 30 * 60_000;

/** So near the end of the key its death says nothing any more. Then we know only at this time whether somebody took the account. Null before. */
export const unsureUntil = (now: number, ends: readonly [number, number]): number | null =>
  now > Math.min(...ends) - NEAR_THE_END ? Math.max(...ends) + AFTER_THE_END : null;

/** What we know after Cloudflare said `status` (0: nothing). `ends`: when the key and the takeover link end. */
export function next(before: Taken, status: number, now: number, ends: readonly [number, number]): Taken {
  if (before.state === 'taken') return before;
  // A setting that is no time: we would no longer see the end coming, and the end looks just like a takeover.
  if (!ends.every((x) => Number.isSafeInteger(x) && x > 0)) return before;
  if (status === 200) return { state: 'waiting', refused: 0 };
  // Cloudflare deletes what nobody took. So whoever still answers was taken. But only a key that is refused lets anybody in, never the time alone.
  if (now > Math.max(...ends) + AFTER_THE_END && (status === 401 || status === 403)) return { ...before, state: 'taken' };
  // Before its first success a key may only be too new, and at the end of its hour it dies by itself. A 403 comes for some seconds with every new address.
  if (before.state !== 'waiting' || status !== 401 || now > Math.min(...ends) - NEAR_THE_END) return before;
  const refused = before.refused + 1;
  return { state: refused < 3 ? 'waiting' : 'taken', refused };
}
