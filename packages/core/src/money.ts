import { z } from 'zod';

export { showMoney } from './show-money.ts';

/** The one network and token this build knows. Real money needs a decision and new code, not a setting. */
export const NETWORK = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
export const TEST_USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

/** Whole base units, as text on the wire and bigint in code. Never a float. */
export const atomic = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/, { abort: true, error: 'must be a whole number of base units, written as text' })
  .refine((s) => s.length < 19 || BigInt(s) <= 9223372036854775807n, 'too large');
export const positiveAtomic = atomic.refine((s) => s !== '0', 'must be more than zero');
