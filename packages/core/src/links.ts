const text = new TextEncoder();
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function hmacKey(secret: Uint8Array): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error('secret too short');
  return crypto.subtle.importKey('raw', secret as Uint8Array<ArrayBuffer>, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
const hmacWith = async (key: CryptoKey, message: string) => new Uint8Array(await crypto.subtle.sign('HMAC', key, text.encode(message)));
const hmac = async (secret: Uint8Array, message: string) => hmacWith(await hmacKey(secret), message);
/** Every part carries its length, so two different lists can never make the same text. */
const join = (label: string, parts: string[]) => [label, ...parts].map((p) => `${text.encode(p).length}:${p}`).join('|');

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
}
const letters = (bytes: Uint8Array, n: number) => Array.from(bytes.subarray(0, n), (b) => ALPHABET[b & 31]).join('');

const DAY = 86_400_000;
const proofOf = async (key: CryptoKey, offer: string, random: string, day: number) =>
  letters(await hmacWith(key, join('axp link v2', [offer, random, String(day)])), 10);

/** `<link>`: 10 random characters, then 10 that prove who made it and on which day. 50 bits each. */
export async function newLink(key: Uint8Array, offer: string, now = Date.now()): Promise<string> {
  const random = letters(crypto.getRandomValues(new Uint8Array(10)), 10);
  return random + (await proofOf(await hmacKey(key), offer, random, Math.floor(now / DAY)));
}
/** A link opens something on the day it was made and the next. */
export const OPENS_FOR = 1;
/** Older than this, we no longer look whether a link was ever real. */
export const KNOWN_FOR = 30;
/** `random` is the part that pays once. `age`: how many days ago it was made. null: nobody with the offer's key made it, or too long ago. */
export async function readLink(
  secret: Uint8Array,
  offer: string,
  link: string,
  now = Date.now(),
): Promise<{ random: string; day: string; age: number } | null> {
  if (!/^[a-z2-7]{20}$/.test(link)) return null;
  const random = link.slice(0, 10);
  const key = await hmacKey(secret);
  const today = Math.floor(now / DAY);
  for (let age = 0; age <= KNOWN_FOR; age++)
    if (same(link.slice(10), await proofOf(key, offer, random, today - age)))
      return { random, day: new Date((today - age) * DAY).toISOString().slice(0, 10), age };
  return null;
}

/**
 * `<offer>/<link>`, or `<offer>/<link>/<open code>-<n>` to come back to one open, or `<offer>/<link>/try-<n>` when we could not say which open it
 * was. The same everywhere, whatever stands before it. `try` is the link itself under a new address, so it pays at most once like the link.
 */
export interface Opening {
  offer: string;
  link: string;
  again: { code: string | null; n: number } | null;
}
export function readOpening(path: string): Opening | null {
  const m = /^([a-z0-9]{6,16})\/([a-z2-7]{20})(?:\/([0-9a-f]{6}|try)-([1-6]))?$/.exec(path);
  if (!m) return null;
  return { offer: m[1] as string, link: m[2] as string, again: m[3] ? { code: m[3] === 'try' ? null : m[3], n: Number(m[4]) } : null };
}
/** Names one open in an address. Knowing it gives nothing without the link. */
export const codeOf = (openId: string) => openId.replaceAll('-', '').slice(0, 6);
export const openingPath = (o: Opening) => `${o.offer}/${o.link}${o.again ? `/${o.again.code ?? 'try'}-${o.again.n}` : ''}`;
/**
 * The next address for the same link. Never the one just opened, because somebody may have kept what it said. null after six, so that nobody is sent round for ever.
 */
export function comeBack(o: Opening, code: string | null): Opening | null {
  const n = (o.again?.n ?? 0) + 1;
  return n > 6 ? null : { ...o, again: { code, n } };
}

export interface Quote {
  resourceId: string;
  offerId: string;
  openId: string;
  contentVersion: string;
  priceAtomic: string;
  payTo: string;
}
/** Ties one payment to one open of one version of one page at one price. Only the publisher's paywall can make it. */
export async function paymentMemo(paywallSecret: Uint8Array, q: Quote): Promise<string> {
  const mac = await hmac(paywallSecret, join('axp memo v1', [q.resourceId, q.offerId, q.openId, q.contentVersion, q.priceAtomic, q.payTo]));
  return Array.from(mac.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}
