import { readCapped } from '@axp/solana';

// Data that is fetched for each open from the publisher's own site, past its paywall. `Desk` calls this and gives
// out what comes back. The key stays there.

/** AXP waits three seconds for a price, and the price needs the data. */
const PATIENCE = 2_000;
/** One value in an object's storage holds 2 MB. */
const MOST = 1_900_000;
/** A shorter one could be guessed: "the answer repeats the key" would say whether a guess stands in the data. */
const SHORTEST = 16;

/** Where the data is, and the fields that must be in it. Without them the answer is something else, such as "please sign in". */
export type Live = { address: string; has: string[] };
/** Why there is no data. The screen has a sentence for each. Nothing in it comes from what the site said, only the number of its answer. */
export type Bad = { why: string; status?: number; field?: string };
export type Data = { body: Uint8Array; type: string };
export type Looked = (Data & { fields: string[] }) | Bad;

/**
 * Some sites repeat the key in their answer, for example in the address of the next page. That would go to the reader and through AXP. Looked for in
 * the text itself and not in what JSON.parse makes of it: of two fields with one name it keeps the last, and the reader gets both.
 */
function holds(text: string, key: string): boolean {
  const written = text.replace(/\\(?:u([0-9a-f]{4})|(.))/gi, (_, hex, sign) =>
    hex ? String.fromCharCode(Number.parseInt(hex, 16)) : sign,
  ); // "\/" is "/"
  const inAddress = written.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))); // "%2F" too
  return written.includes(key) || inAddress.includes(key);
}

const host = (h: string) => h.toLowerCase().replace(/\.$/, '');
/** Looks at what somebody typed, before anything is sent. `own`: the host names of this program, which must not ask itself. */
export function typed(address: string, key: string, own: string[]): { address: string } | Bad {
  // Such as a quotation mark that came along with the paste. Cloudflare's runtime would warn about it in the log, with the whole key in the warning.
  if (!/^[\x21-\x7e]+$/.test(key)) return { why: 'bad_key' };
  if (key.length < SHORTEST) return { why: 'short_key' };
  const at = URL.parse(address.trim());
  const safe = at?.protocol === 'https:' || (at?.protocol === 'http:' && at.hostname === '127.0.0.1'); // this computer: for tests
  if (!at || !safe || at.username || at.password) return { why: 'bad_address' };
  if (own.some((o) => o && host(new URL(`http://${o}`).hostname) === host(at.hostname) && at.hostname !== '127.0.0.1'))
    return { why: 'own_address' };
  if (holds(address, key) || holds(at.href, key)) return { why: 'key_in_address' }; // addresses land in logs
  at.hash = '';
  return { address: at.href };
}

const STATUS: Record<number, string> = { 401: 'refused', 402: 'pay', 403: 'forbidden', 404: 'nothing', 410: 'nothing', 429: 'too_often' };

/**
 * Fetches the data as one of the site's own customers, so past its paywall. Everything but a clean answer with the promised fields is no data.
 * Without a key it asks as a stranger would.
 */
export async function readLive({ address, has }: Live, key: string | undefined): Promise<Looked> {
  try {
    const r = await fetch(address, {
      headers: key === undefined ? {} : { authorization: `Bearer ${key}` },
      redirect: 'manual', // the key goes nowhere else
      cache: 'no-store',
      signal: AbortSignal.timeout(PATIENCE),
    });
    const type = r.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (r.status !== 200 || type !== 'application/json') {
      await r.body?.cancel();
      if (r.status === 200) return { why: 'not_json' };
      return { why: STATUS[r.status] ?? (r.status >= 300 && r.status < 400 ? 'moved' : 'status'), status: r.status };
    }
    const body = await readCapped(r, MOST);
    let text: string;
    let data: unknown;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(body);
      data = JSON.parse(text);
    } catch {
      return { why: 'not_json' };
    }
    if (key !== undefined && holds(text, key)) return { why: 'repeats' };
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return { why: 'not_object' };
    const field = has.find((f) => !Object.hasOwn(data, f));
    if (field !== undefined) return { why: 'field', field };
    return { body, type, fields: Object.keys(data) };
  } catch (error) {
    const { name, message } = error as Error;
    return { why: name === 'TimeoutError' ? 'slow' : message === 'answer is too large' ? 'too_large' : 'no_connection' };
  }
}
