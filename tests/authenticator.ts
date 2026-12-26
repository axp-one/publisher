// A passkey and a wallet in a few lines, for the tests. Everything a browser would do rightly can be asked to go wrong here.

import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';
import { getBase58Decoder } from '@solana/kit';

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const sha = (b: string | Uint8Array) => createHash('sha256').update(b).digest();
/** The one kind of writing that passkeys use (CBOR), as much of it as we need. */
export function cbor(x: unknown): Buffer {
  const head = (kind: number, n: number) => n < 24 ? Buffer.from([(kind << 5) | n]) : n < 256 ? Buffer.from([(kind << 5) | 24, n]) : Buffer.from([(kind << 5) | 25, n >> 8, n & 255]);
  if (typeof x === 'number') return x < 0 ? head(1, -1 - x) : head(0, x);
  if (x instanceof Uint8Array) return Buffer.concat([head(2, x.length), x]);
  if (typeof x === 'string') return Buffer.concat([head(3, Buffer.byteLength(x)), Buffer.from(x)]);
  if (Array.isArray(x)) return Buffer.concat([head(4, x.length), ...x.map(cbor)]);
  const all = [...(x as Map<unknown, unknown>)];
  return Buffer.concat([head(5, all.length), ...all.flatMap(([k, v]) => [cbor(k), cbor(v)])]);
} // biome-ignore format: a table

type Kind = 'ES256' | 'EdDSA' | 'RS256' | 'ES384';
export interface Wrong {
  origin?: string;
  rp?: string;
  /** 1 present, 4 recognised, 64 with a new key. */
  flags?: number;
  crossOrigin?: boolean;
  topOrigin?: string;
  type?: string;
  counter?: number;
  statement?: [string, Map<string, unknown>];
  id?: string;
  signature?: (s: Buffer) => Buffer;
}
export class Passkey {
  readonly id = b64(randomBytes(16));
  readonly #origin: string;
  readonly #kind: Kind;
  readonly #secret: KeyObject;
  readonly #cose: Buffer;
  constructor(origin: string, kind: Kind = 'ES256') {
    this.#origin = origin;
    this.#kind = kind;
    const pair = kind === 'EdDSA' ? generateKeyPairSync('ed25519') : kind === 'RS256' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: kind === 'ES256' ? 'P-256' : 'P-384' });
    this.#secret = pair.privateKey;
    const { x = '', y = '', n = '', e = '' } = pair.publicKey.export({ format: 'jwk' }) as Record<string, string>;
    const raw = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
    this.#cose = cbor(new Map<number, unknown>(
      kind === 'EdDSA' ? [[1, 1], [3, -8], [-1, 6], [-2, raw(x)]]
      : kind === 'RS256' ? [[1, 3], [3, -257], [-1, raw(n)], [-2, raw(e)]]
      : [[1, 2], [3, kind === 'ES256' ? -7 : -35], [-1, kind === 'ES256' ? 1 : 2], [-2, raw(x)], [-3, raw(y)]]));
  } // biome-ignore format: a table
  #client = (type: string, challenge: string, w: Wrong) =>
    Buffer.from(
      JSON.stringify({
        type: w.type ?? type,
        challenge,
        origin: w.origin ?? this.#origin,
        crossOrigin: w.crossOrigin ?? false,
        ...(w.topOrigin ? { topOrigin: w.topOrigin } : {}),
      }),
    );
  #data(w: Wrong, flags: number) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(w.counter ?? 0);
    return Buffer.concat([sha(w.rp ?? new URL(this.#origin).hostname), Buffer.from([w.flags ?? flags]), counter]);
  }
  #sign = (data: Buffer) => sign(this.#kind === 'EdDSA' ? null : this.#kind === 'ES384' ? 'sha384' : 'sha256', data, this.#secret);
  make(challenge: string, w: Wrong = {}) {
    const id = Buffer.from(this.id, 'base64url');
    const data = Buffer.concat([this.#data(w, 0x45), Buffer.alloc(16), Buffer.from([0, id.length]), id, this.#cose]);
    const client = this.#client('webauthn.create', challenge, w);
    const [fmt, statement] = w.statement ?? ['none', new Map()];
    if (fmt === 'packed' && !statement.has('sig')) statement.set('alg', -7).set('sig', new Uint8Array(this.#sign(Buffer.concat([data, sha(client)]))));
    const object = cbor(new Map<string, unknown>([['fmt', fmt], ['attStmt', statement], ['authData', new Uint8Array(data)]]));
    return { id: w.id ?? this.id, rawId: w.id ?? this.id, type: 'public-key', response: { clientDataJSON: b64(client), attestationObject: b64(object) } };
  } // biome-ignore format: long lines
  use(challenge: string, w: Wrong = {}) {
    const [data, client] = [this.#data(w, 0x05), this.#client('webauthn.get', challenge, w)];
    const signature = this.#sign(Buffer.concat([data, sha(client)]));
    return { id: w.id ?? this.id, rawId: w.id ?? this.id, type: 'public-key', response: { clientDataJSON: b64(client), authenticatorData: b64(data), signature: b64(w.signature?.(signature) ?? signature) } };
  } // biome-ignore format: long lines
}
export class TestWallet {
  readonly #pair = generateKeyPairSync('ed25519');
  readonly address = getBase58Decoder().decode(
    Buffer.from((this.#pair.publicKey.export({ format: 'jwk' }) as { x: string }).x, 'base64url'),
  );
  sign = (text: string) => sign(null, Buffer.from(text), this.#pair.privateKey).toString('base64');
}
