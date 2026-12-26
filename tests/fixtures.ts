import { randomBytes } from 'node:crypto';
import { getBase58Decoder } from '@solana/kit';
export const address = () => getBase58Decoder().decode(randomBytes(32));
