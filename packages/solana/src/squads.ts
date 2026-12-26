import { type Address, address, getAddressEncoder, getProgramDerivedAddress } from '@solana/kit';

export type { Address };
export const SQUADS = address('SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf');
export const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const SYSTEM = address('11111111111111111111111111111111');
export const ATA = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');

const seed = (a: Address) => getAddressEncoder().encode(a);
const cached = new Map<string, Address>();
/** Working these out takes a few hashes each, and the same few come back all day. */
async function derived(program: Address, seeds: Parameters<typeof getProgramDerivedAddress>[0]['seeds'], name: string): Promise<Address> {
  const known = cached.get(name);
  if (known) return known;
  const [found] = await getProgramDerivedAddress({ programAddress: program, seeds });
  if (cached.size > 5000) cached.clear();
  cached.set(name, found);
  return found;
}
/** The token account a wallet normally uses for one token. */
export const tokenAccountOf = (owner: Address, mint: Address) =>
  derived(ATA, [seed(owner), seed(TOKEN), seed(mint)], `ata ${owner} ${mint}`);
/** Where a Squads multisig keeps its money. AXP uses vault 0 only. */
export const vaultOf = (multisig: Address) => derived(SQUADS, ['multisig', seed(multisig), 'vault', Uint8Array.of(0)], `vault ${multisig}`);
