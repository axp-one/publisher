import { node, type Rpc } from './rpc.ts';

/** What became of a transaction, and in which block. Undefined: this node does not know (yet). */
export async function fateOf(rpc: Rpc, tx: string): Promise<{ landed: boolean; slot: bigint } | undefined> {
  type Status = { err: unknown; slot: number; confirmationStatus: string | null } | null;
  const { value } = await rpc<{ value: Status[] }>('getSignatureStatuses', [[tx], { searchTransactionHistory: true }]);
  const s = value[0];
  if (!s || !['confirmed', 'finalized'].includes(s.confirmationStatus as string)) return undefined;
  return { landed: s.err === null, slot: BigInt(s.slot) };
}
/** Did this payment go through? True: it did, and moved everything it says. False: it failed. Undefined: this node does not know (yet). */
export const hasLanded = async (at: Rpc | string, tx: string): Promise<boolean | undefined> =>
  (await fateOf(typeof at === 'string' ? node(at) : at, tx))?.landed;
