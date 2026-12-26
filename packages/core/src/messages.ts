import { z } from 'zod';
import { atomic, NETWORK, positiveAtomic, showMoney, TEST_USDC } from './money.ts';
import { adLine, advertiserName, label, landingUrl } from './text.ts';

// strictObject: a field we do not know is refused, not ignored.
const id = z.uuid();
const seconds = z.int().positive();
const v = z.literal(1);
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Exactly 32 bytes. Many texts of the right length and letters are not an address, and money sent there is refused much later. */
function is32Bytes(s: string): boolean {
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(BASE58.indexOf(c));
  const zeros = s.length - s.replace(/^1+/, '').length;
  return zeros + (n === 0n ? 0 : Math.ceil(n.toString(16).length / 2)) === 32;
}
export const solanaAddress = z
  .string()
  .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, { abort: true, error: 'must be a Solana address' })
  .refine(is32Bytes, 'must be a Solana address');
export const memo = z.string().regex(/^[0-9a-f]{32}$/);
export const offerCode = z.string().regex(/^[a-z0-9]{6,16}$/);
const openCode = z.string().regex(/^[0-9a-f]{6}$/);

/** The one correct way to write a path. Two spellings of the same page would be two pages with two prices. */
function plainPath(p: string): boolean {
  try {
    const decoded = decodeURI(p);
    if (encodeURI(decoded) !== p || /%25|%2F|%5C|%3F|%23/i.test(p) || /[\p{C}\\]/u.test(decoded)) return false;
    return !p.includes('//') && !p.split('/').some((s) => s === '.' || s === '..') && !/^\/\.axp(\/|$)/i.test(p);
  } catch {
    return false;
  }
}
export const publicPath = z
  .string()
  .max(1000, { abort: true, error: 'may be at most 1000 characters' })
  .regex(/^\/[^?#\s]*$/, { abort: true, error: 'must start with / and have no spaces, ? or #' })
  .refine((p) => !p.includes('*'), 'may not have a *') // one page, not a group of them
  .refine(plainPath, 'must be a plain address: no //, no .. and no coded / ? # %');
const hash = z.string().regex(/^sha256:[0-9a-f]{64}$/);
/** A public Ed25519 key as our own messages write it. */
export const publicKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const money = { asset: z.literal(TEST_USDC), network: z.literal(NETWORK) };
const transactionId = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/);
const asked = { v, siteId: id, openId: id, resourceId: id, offerId: offerCode, iat: seconds, exp: seconds };
const shortLived = (t: { iat: number; exp: number }) => t.exp > t.iat && t.exp - t.iat <= 60;

export const messages = {
  offers: z.strictObject({
    v,
    siteId: id,
    version: z.int().positive(),
    issuedAt: seconds,
    items: z
      .array(
        z.strictObject({
          offerId: offerCode,
          resourceId: id,
          priceAtomic: positiveAtomic,
          ...money,
          advertiserName,
          line: adLine,
          /** Left out when the ad has none, here and below: programs from before it take such a message as ever. */
          landingUrl: landingUrl.optional(),
          linkKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
          /** Zero: honoured, but no longer shown. */
          showUntil: z.int().nonnegative(),
          honourUntil: seconds,
          /** Which wording AXP has in mind. The program shows its own, so this changes nothing here. */
          templateVersion: z.int().positive(),
        }),
      )
      .max(4000)
      .refine((items) => items.every((i) => i.honourUntil >= i.showUntil), 'honourUntil must not be before showUntil')
      .refine((items) => new Set(items.map((i) => i.offerId)).size === items.length, 'an offer twice')
      .refine((items) => {
        const shown = items.filter((i) => i.showUntil > 0);
        return new Set(shown.map((i) => i.resourceId)).size === shown.length;
      }, 'one shown offer per page'),
  }),
  config: z.strictObject({
    v,
    siteId: id,
    version: z.int().positive(),
    expiresAt: seconds,
    resources: z
      .array(
        z.strictObject({
          resourceId: id,
          publicPath,
          title: label(200),
          /** The data is kept under its own fingerprint, so an open always gets exactly what it was quoted for. */
          contentHash: hash,
          priceAtomic: positiveAtomic,
          sponsored: z.boolean(),
        }),
      )
      .max(2000)
      .refine((r) => new Set(r.map((x) => x.publicPath)).size === r.length, 'one price per path'),
  }),
  /** AXP to a publisher's paywall: whoever sends this request does it for AXP, for this one open. */
  ask: z
    .discriminatedUnion('act', [
      z.strictObject({ ...asked, act: z.literal('quote') }),
      z.strictObject({ ...asked, act: z.literal('pay'), paymentHash: hash, accessHash: hash }),
      z.strictObject({ ...asked, act: z.literal('fetch'), accessHash: hash }),
    ])
    .refine(shortLived, 'a request lives for at most 60 seconds'),
  /** Somebody opened an offer link on the publisher's site. The site tells us who, because we cannot see it ourselves. */
  visit: z
    .strictObject({
      v,
      siteId: id,
      offerId: offerCode,
      link: z.string().max(40),
      /** Coming back: how many times already, and the code of the open. Without a code it is the link itself, opened once more. */
      again: z.strictObject({ code: openCode.nullable(), n: z.int().min(1).max(6) }).nullable(),
      address: z.string().max(45),
      agent: z.string().max(400),
      iat: seconds,
      exp: seconds,
    })
    .refine(shortLived, 'a visit lives for at most 60 seconds'),
  /**
   * The price of one new open, made by the site when somebody opens a link, and sent beside that visit. `visit` is the
   * fingerprint of exactly that visit, so the price is good with no other.
   */
  price: z
    .strictObject({
      v,
      siteId: id,
      openId: id,
      resourceId: id,
      offerId: offerCode,
      visit: hash,
      quote: z.lazy(() => quote),
      iat: seconds,
      exp: seconds,
    })
    .refine(shortLived, 'a price beside a visit lives for at most 60 seconds'),
  /** The site's own program answered an assistant with the data of this open. That it arrived nobody can see. */
  gave: z.strictObject({ v, siteId: id, openId: id, contentHash: hash, at: seconds }),
  /** Which data stands on which page now, as fingerprints. The data itself stays with the publisher. */
  data: z
    .strictObject({
      v,
      siteId: id,
      pages: z.record(id, hash).refine((p) => Object.keys(p).length <= 500, 'at most 500 pages'),
      /** What the publisher set in their own Worker. AXP makes no offer that would be paid any other way. */
      payTo: solanaAddress,
      lowestPriceAtomic: atomic,
      iat: seconds,
      exp: seconds,
    })
    .refine(shortLived, 'a message about data lives for at most 60 seconds'),
  /** The site asks which pages it has at AXP. Kept apart from `data`: an empty list there would take everything off sale. */
  pages: z.strictObject({ v, siteId: id, iat: seconds, exp: seconds }).refine(shortLived, 'a question lives for at most 60 seconds'),
  /** The publisher's own receipt, signed by its paywall. */
  sale: z.strictObject({
    v,
    openId: id,
    siteId: id,
    resourceId: id,
    offerId: offerCode,
    contentHash: hash,
    amountAtomic: positiveAtomic,
    ...money,
    payTo: solanaAddress,
    memo,
    paymentHash: hash.nullable(),
    tx: transactionId,
    paidAt: seconds,
  }),
  final: z.discriminatedUnion('result', [
    z.strictObject({ v, openId: id, memo, result: z.literal('paid'), tx: transactionId, slot: atomic, at: seconds }),
    z.strictObject({ v, openId: id, memo, result: z.literal('cannot_land'), at: seconds }),
  ]),
  /** The list of AXP's own public keys, signed by the offline root key. */
  keys: z.strictObject({
    v,
    version: z.int().positive(),
    issuedAt: seconds,
    expiresAt: seconds,
    keys: z
      .array(
        z.strictObject({
          kid: z.string().regex(/^[a-z0-9-]{4,40}$/),
          // Any word: a program that is older than AXP's list must be able to read it, and a key counts only for the kinds that somebody asks
          // about. AXP's own list names none of the publisher's. They stand here only for the one key of a site (oneKey in signing.ts).
          signs: z.array(z.string().regex(/^[a-z_]{1,20}$/)).min(1),
          x: publicKey,
          notBefore: seconds,
          notAfter: seconds,
          /** Its private half may be in the wrong hands: nothing it signed counts any more, whatever date is written inside. */
          revoked: z.boolean(),
        }),
      )
      .max(50)
      .refine((k) => new Set(k.map((x) => x.kid)).size === k.length, 'key ids must differ'),
  }),
} as const;
export type MessageType = keyof typeof messages;
export type Message<T extends MessageType> = z.infer<(typeof messages)[T]>;

/** AXP's answer to `pages`. Only names to choose from: AXP decides neither what stands on a page nor what is sold there. */
export const pagesAnswer = z.object({
  pages: z.array(z.object({ id, path: publicPath, title: label(200), price: positiveAtomic })).max(500),
});
export type PageAtAxp = z.infer<typeof pagesAnswer>['pages'][number];

/** A price as the x402 protocol writes it. The memo in `extra` ties the payment to one open. */
export const quote = z.strictObject({
  scheme: z.literal('exact'),
  network: z.literal(NETWORK),
  amount: positiveAtomic,
  asset: z.literal(TEST_USDC),
  payTo: solanaAddress,
  maxTimeoutSeconds: z.int().positive().max(300),
  extra: z.strictObject({ feePayer: solanaAddress, memo }),
});
export type X402Quote = z.infer<typeof quote>;

/** The one sentence that says who paid. */
export const disclosure = (d: { advertiserName: string; amountAtomic: string; host: string }) =>
  `Sponsored: ${d.advertiserName} paid ${showMoney(BigInt(d.amountAtomic))} to ${d.host} for this data.`;

/** The largest data we carry. A paywall must refuse to sell more, because nobody could hand it over. */
export const DATA_MAX = 10_000_000;
/** Data is text that can be shown with one line about the sponsor above it. No programs, no archives. */
export const DATA_TYPES = ['text/csv', 'application/json', 'text/plain', 'text/markdown', 'text/html'];

export async function sha256(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const d = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return `sha256:${Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
