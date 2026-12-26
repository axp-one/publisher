import { sha256 } from '@axp/core';
import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase58Decoder,
  getBase58Encoder,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  type Instruction,
  pipe,
  type SignatureBytes,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  verifySignature,
} from '@solana/kit';
import { SQUADS, SYSTEM, TOKEN, tokenAccountOf, vaultOf } from './squads.ts';

export const MEMO_PROGRAM = address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
export const BUDGET = address('ComputeBudget111111111111111111111111111111');
const USE_LIMIT = Uint8Array.of(16, 57, 130, 127, 193, 20, 155, 134);
export const DECIMALS = 6;

/** Everything that decides what a payment does. Two payments with the same terms are the same bytes. */
export interface PaymentTerms {
  multisig: Address;
  spendingLimit: Address;
  /** The advertiser's limited key. */
  payKey: Address;
  payTo: Address;
  mint: Address;
  amount: bigint;
  memo: string;
  /** Whoever pays the network fee and signs last: the publisher's payment service. */
  feePayer: Address;
  blockhash: string;
  /** How much work the network may do for it. */
  units: number;
}
export interface ReadPayment extends PaymentTerms {
  vault: Address;
  source: Address;
  destination: Address;
  /** What the payment is, whoever signs it last. One payment, one hash. */
  hash: string;
}
export class BadPayment extends Error {}

export const u32 = (n: number) => new Uint8Array(new Uint32Array([n]).buffer);
export const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
export const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
export const equal = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

async function instructions(t: PaymentTerms): Promise<Instruction[]> {
  const vault = await vaultOf(t.multisig);
  const [from, to] = await Promise.all([tokenAccountOf(vault, t.mint), tokenAccountOf(t.payTo, t.mint)]);
  const { READONLY, WRITABLE, READONLY_SIGNER } = AccountRole;
  return [
    { programAddress: BUDGET, data: join(Uint8Array.of(2), u32(t.units)) },
    { programAddress: BUDGET, data: join(Uint8Array.of(3), u64(1n)) },
    {
      programAddress: SQUADS,
      accounts: [
        { address: t.multisig, role: READONLY },
        { address: t.payKey, role: READONLY_SIGNER },
        { address: t.spendingLimit, role: WRITABLE },
        { address: vault, role: WRITABLE },
        { address: t.payTo, role: WRITABLE },
        { address: SYSTEM, role: READONLY },
        { address: t.mint, role: READONLY },
        { address: from, role: WRITABLE },
        { address: to, role: WRITABLE },
        { address: TOKEN, role: READONLY },
      ],
      data: join(USE_LIMIT, u64(t.amount), Uint8Array.of(DECIMALS, 0)), // the last 0: no Squads memo
    },
    { programAddress: MEMO_PROGRAM, data: new TextEncoder().encode(t.memo) },
  ];
}
async function compile(t: PaymentTerms) {
  const list = await instructions(t);
  return compileTransaction(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(t.feePayer, m),
      // Only the blockhash is part of the payment. When it ends is kept beside it, never inside.
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: t.blockhash as Blockhash, lastValidBlockHeight: 0n }, m),
      (m) => appendTransactionMessageInstructions(list, m),
    ),
  );
}

/**
 * Reads a payment out of a Squads vault, of exactly the shape that AXP's signers make, and refuses anything else. It takes out the terms, builds the same payment again and compares
 * every byte, so there is no room for an extra instruction, account or right that nobody looked at.
 */
export async function readPayment(wire: string): Promise<ReadPayment> {
  try {
    const bytes = getBase64Encoder().encode(wire) as Uint8Array;
    if (bytes.length > 1232 || getBase64Decoder().decode(bytes) !== wire) throw new BadPayment('not one transaction');
    const tx = getTransactionDecoder().decode(bytes);
    const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (m.version !== 0 || m.addressTableLookups?.length) throw new BadPayment('wrong kind of transaction');
    const [limit, , use, memo] = m.instructions;
    if (m.instructions.length !== 4 || !limit?.data || !use?.data || !memo?.data) throw new BadPayment('wrong instructions');
    const at = (n: number) => {
      const a = m.staticAccounts[use.accountIndices?.[n] ?? -1];
      if (!a) throw new BadPayment('account missing');
      return a;
    };
    const view = (d: { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }) =>
      new DataView(d.buffer, d.byteOffset, d.byteLength);
    if (use.data.length !== 18 || limit.data.length !== 5) throw new BadPayment('wrong instructions');
    const terms: PaymentTerms = {
      multisig: at(0),
      payKey: at(1),
      spendingLimit: at(2),
      payTo: at(4),
      mint: at(6),
      amount: view(use.data).getBigUint64(8, true),
      memo: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(memo.data as Uint8Array),
      feePayer: m.staticAccounts[0] as Address,
      blockhash: m.lifetimeToken,
      units: view(limit.data).getUint32(1, true),
    };
    if (!/^[0-9a-f]{32}$/.test(terms.memo) || terms.amount === 0n || terms.feePayer === terms.payKey) throw new BadPayment('wrong terms');
    if (!equal((await compile(terms)).messageBytes, tx.messageBytes)) throw new BadPayment('something else is in this payment');
    const mine = tx.signatures[terms.payKey];
    if (!mine || !(await verifySignature(await getPublicKeyFromAddress(terms.payKey), mine as SignatureBytes, tx.messageBytes)))
      throw new BadPayment('not signed by the limited key');
    const vault = await vaultOf(terms.multisig);
    return {
      ...terms,
      vault,
      source: await tokenAccountOf(vault, terms.mint),
      destination: await tokenAccountOf(terms.payTo, terms.mint),
      hash: await sha256(Uint8Array.from(tx.messageBytes)),
    };
  } catch (error) {
    throw error instanceof BadPayment ? error : new BadPayment('cannot be read');
  }
}

/** Checks a payment against what was agreed. Every field must be named, so none can be forgotten. */
export function mustMatch(
  p: ReadPayment,
  want: Pick<ReadPayment, 'payTo' | 'mint' | 'amount' | 'memo' | 'feePayer'> & { vault: Address | null },
) {
  for (const k of ['payTo', 'mint', 'amount', 'memo', 'feePayer'] as const) if (p[k] !== want[k]) throw new BadPayment(`wrong ${k}`);
  if (want.vault !== null && p.vault !== want.vault) throw new BadPayment('wrong vault');
}

/**
 * Is this the number of exactly this payment? On Solana the number is the signature of whoever pays the network fee, here the payment service,
 * over the whole payment. So nobody else can make one up. It proves that the service signed the payment to send it. A payment that failed on chain has it too: see hasLanded.
 */
export async function isNumberOf(number: string, wire: string): Promise<boolean> {
  try {
    const signature = getBase58Encoder().encode(number) as unknown as SignatureBytes;
    const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
    const { feePayer } = await readPayment(wire);
    return signature.length === 64 && (await verifySignature(await getPublicKeyFromAddress(feePayer), signature, messageBytes));
  } catch {
    return false;
  }
}

export const base58 = (b: Uint8Array) => getBase58Decoder().decode(b);
