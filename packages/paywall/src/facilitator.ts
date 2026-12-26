import { NETWORK, solanaAddress, type X402Quote } from '@axp/core';
import { readCapped } from '@axp/solana';
import { z } from 'zod';
import type { Settled } from './open.ts';

const supported = z.object({
  kinds: z.array(
    z.object({ x402Version: z.number(), scheme: z.string(), network: z.string(), extra: z.record(z.string(), z.unknown()).optional() }),
  ),
});
const verified = z.object({ isValid: z.boolean() });
const settled = z.object({
  success: z.boolean(),
  errorReason: z.string().optional(),
  transaction: z.string().optional(),
  network: z.string().optional(),
});

/** The payment service the publisher chose. It checks the payment, pays the network fee and sends it. */
export interface Remembered {
  url: string;
  feePayer: string;
  at: number;
}
/** `memory`: keeps the last answer for an object that has been forgotten in between. It counts no longer than the one in memory. */
export function facilitator(url: string, memory?: { get(): Remembered | undefined; put(r: Remembered): void }) {
  const call = async (path: string, ms: number, body?: unknown): Promise<unknown> => {
    const r = await fetch(`${url}${path}`, {
      ...(body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(ms),
    });
    const text = new TextDecoder().decode(await readCapped(r, 200_000));
    // Some services answer a refused payment with 400 and the reason in the usual shape.
    if (r.status !== 200 && r.status !== 400 && r.status !== 402) throw new Error(`payment service: ${r.status}`);
    return JSON.parse(text);
  };
  const wrap = (paymentPayload: unknown, paymentRequirements: X402Quote) => ({ x402Version: 2, paymentPayload, paymentRequirements });
  let known: { feePayer: string; at: number } | undefined; // helps only where one object serves many opens
  let failed = 0;
  let asking: Promise<string> | undefined; // whoever comes meanwhile waits for the same answer; it ends after three seconds
  const ask = async (): Promise<string> => {
    const kind = supported
      .parse(await call('/supported', 3_000))
      .kinds.find((k) => k.x402Version === 2 && k.scheme === 'exact' && k.network === NETWORK);
    if ((kind?.extra?.features as { smartWalletSupported?: unknown } | undefined)?.smartWalletSupported !== true)
      throw new Error('payment service does not take payments from vaults');
    known = { feePayer: solanaAddress.parse(kind?.extra?.feePayer), at: Date.now() };
    memory?.put({ url, ...known });
    return known.feePayer;
  };
  return {
    /** Who pays the network fee. Only a service that says it takes payments from vaults will do. */
    async feePayer(): Promise<string> {
      if (!known) {
        const kept = memory?.get();
        if (kept?.url === url) known = kept; // the publisher may have chosen another service since
      }
      if (known && Date.now() - known.at < 5 * 60_000) return known.feePayer;
      asking ??= ask()
        .catch((error) => {
          failed = Date.now();
          throw error;
        })
        .finally(() => {
          asking = undefined;
        });
      return asking;
    },
    /** So that the answer is there when it is needed. Anybody can cause this one, so a service in trouble is left alone for a while. */
    ahead(): void {
      if (Date.now() - failed > 10_000) void this.feePayer().catch(() => {});
    },
    verify: async (payload: unknown, q: X402Quote) => verified.parse(await call('/verify', 8_000, wrap(payload, q))).isValid,
    async settle(payload: unknown, q: X402Quote): Promise<Settled> {
      const r = settled.parse(await call('/settle', 25_000, wrap(payload, q)));
      const tx = r.transaction && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(r.transaction) ? r.transaction : undefined;
      if (r.success && tx) return { is: 'paid', tx };
      // Every other answer proves nothing: the service may say "failed" about a payment that lands after all.
      return r.errorReason === 'settlement_pending' ? { is: 'pending', ...(tx && { tx }) } : { is: 'unclear' };
    },
  };
}
