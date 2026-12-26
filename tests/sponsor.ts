// The sponsor's side of a payment, for tests. Written out by hand and not with the program's own code: what the program reads must be this.

import { type Address, MEMO_PROGRAM, SQUADS, SYSTEM, TOKEN, tokenAccountOf, vaultOf } from '@axp/solana';
import * as K from '@solana/kit';

export interface Terms {
  multisig: Address;
  spendingLimit: Address;
  payKey: Address;
  payTo: Address;
  mint: Address;
  amount: bigint;
  memo: string;
  feePayer: Address;
  blockhash: string;
  units: number;
}
const BUDGET = K.address('ComputeBudget111111111111111111111111111111');
const { READONLY, WRITABLE, READONLY_SIGNER } = K.AccountRole;
const number = (n: number | bigint, bytes: 4 | 8) => {
  const view = new DataView(new ArrayBuffer(bytes));
  if (bytes === 4) view.setUint32(0, Number(n), true);
  else view.setBigUint64(0, BigInt(n), true);
  return new Uint8Array(view.buffer);
};

/** One payment out of a Squads vault, signed with the sponsor's limited key. The payment service still has to sign it. */
export async function signedPayment(t: Terms, key: CryptoKey): Promise<string> {
  const vault = await vaultOf(t.multisig);
  const [from, to] = await Promise.all([tokenAccountOf(vault, t.mint), tokenAccountOf(t.payTo, t.mint)]);
  const accounts: [Address, K.AccountRole][] = [
    [t.multisig, READONLY], [t.payKey, READONLY_SIGNER], [t.spendingLimit, WRITABLE], [vault, WRITABLE], [t.payTo, WRITABLE],
    [SYSTEM, READONLY], [t.mint, READONLY], [from, WRITABLE], [to, WRITABLE], [TOKEN, READONLY],
  ]; // biome-ignore format: in the order that Squads wants
  const steps: K.Instruction[] = [
    { programAddress: BUDGET, data: Uint8Array.of(2, ...number(t.units, 4)) },
    { programAddress: BUDGET, data: Uint8Array.of(3, ...number(1, 8)) },
    {
      programAddress: SQUADS,
      accounts: accounts.map(([address, role]) => ({ address, role })),
      data: Uint8Array.of(16, 57, 130, 127, 193, 20, 155, 134, ...number(t.amount, 8), 6, 0), // "use this limit", how much, decimals, no memo of Squads
    },
    { programAddress: MEMO_PROGRAM, data: new TextEncoder().encode(t.memo) },
  ];
  const tx = K.compileTransaction(
    K.pipe(
      K.createTransactionMessage({ version: 0 }),
      (m) => K.setTransactionMessageFeePayer(t.feePayer, m),
      (m) => K.setTransactionMessageLifetimeUsingBlockhash({ blockhash: t.blockhash as K.Blockhash, lastValidBlockHeight: 0n }, m),
      (m) => K.appendTransactionMessageInstructions(steps, m),
    ),
  );
  const signature = await K.signBytes(key, Uint8Array.from(tx.messageBytes));
  return K.getBase64Decoder().decode(K.getTransactionEncoder().encode({ ...tx, signatures: { ...tx.signatures, [t.payKey]: signature } }));
}
