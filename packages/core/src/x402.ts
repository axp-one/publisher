import { z } from 'zod';
import type { X402Quote } from './messages.ts';
import { advertiserName, label, landingUrl } from './text.ts';
export const SIGNATURE = 'payment-signature';
export const RESPONSE = 'payment-response';
const HEADER_MAX = 12_000;
/** How long each step took at the publisher's program, for AXP's own log: `checked=310,settled=1460`, in milliseconds since the payment came. */
export const STEPS = 'x-axp-steps';

export function toHeader(value: unknown): string {
  return btoa(Array.from(new TextEncoder().encode(JSON.stringify(value)), (b) => String.fromCharCode(b)).join(''));
}
export function fromHeader(text: string | null): unknown {
  if (!text || text.length > HEADER_MAX) throw new Error('header is missing or too long');
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0))),
  );
}
export const askToPay = (url: string, q: X402Quote) =>
  toHeader({ x402Version: 2, error: 'payment required', resource: { url }, accepts: [q] });

export const paymentPayload = (url: string, q: X402Quote, transaction: string) => ({
  x402Version: 2,
  resource: { url },
  accepted: q,
  payload: { transaction },
});
const payload = z.object({ x402Version: z.literal(2), payload: z.object({ transaction: z.string().max(4096) }) });
/** Only the payment itself. What it is said to be for is never taken from the payer. */
export const readPresented = (headers: Headers): string => payload.parse(fromHeader(headers.get(SIGNATURE))).payload.transaction;

/** One open of one page. Its address. */
export const paidUrl = (host: string, o: { resourceId: string; offerId: string; openId: string }) =>
  `${/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? 'http' : 'https'}://${host}/.axp/paid/${o.resourceId}/${o.offerId}/${o.openId}`;

// ───── the short route: the visit brings the price, and AXP's answer brings the signed payment ─────

/** Beside the visit: the signed price of one new open. */
export const PRICE = 'x-axp-price';
/** Also beside the visit: when it reached the site, in milliseconds. An assistant counts from there. */
export const BEGAN = 'x-axp-began';
/** Beside the data that AXP collects afterwards: the site's signed word that an assistant was answered with it. */
export const GAVE = 'x-axp-gave';
/** How AXP's answer to a visit says that it is a payment and not a page. A program from before refuses any type but a page. */
export const PAYMENT_TYPE = 'application/vnd.axp.payment+json';
/** Not strict: a program that is not the newest must be able to take what a newer AXP adds. */
export const payment = z.object({
  openId: z.uuid(),
  /** AXP's signed request to take exactly this payment. */
  ask: z.string().min(1).max(8_000),
  wire: z.string().min(1).max(4_096),
  /** What the page above the data says. */
  title: label(200),
  advertiserName,
  landingUrl: landingUrl.nullable(),
  disclosure: z.string().min(1).max(600),
  receipt: z
    .string()
    .max(500)
    .regex(/^https?:\/\/[^\s"'<>]+$/),
});
export type Payment = z.infer<typeof payment>;
