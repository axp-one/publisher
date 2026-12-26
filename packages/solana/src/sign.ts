import { type Address, getBase58Encoder, getPublicKeyFromAddress, type SignatureBytes, verifySignature } from '@solana/kit';

/** Did this wallet sign exactly this text? A signature comes as base58 text, or as its 64 bytes. Anything unreadable is a no. */
export async function isSignedBy(wallet: Address, text: string, signature: string | Uint8Array): Promise<boolean> {
  try {
    const bytes = (typeof signature === 'string' ? getBase58Encoder().encode(signature) : signature) as unknown as SignatureBytes;
    return bytes.length === 64 && (await verifySignature(await getPublicKeyFromAddress(wallet), bytes, new TextEncoder().encode(text)));
  } catch {
    return false;
  }
}
