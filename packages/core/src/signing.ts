import { CompactSign, compactVerify, decodeProtectedHeader, exportJWK, generateKeyPair, importJWK } from 'jose';
import type { Message, MessageType } from './messages.ts';
import { messages } from './messages.ts';

export interface SigningKey {
  kid: string;
  key: CryptoKey;
}
export type KeyList = Message<'keys'>['keys'];
/** Largest signed message of each kind, in characters. 4,000 offers with the longest names in Hindi, three bytes a letter, make 5.5 million. */
const LARGEST: Record<MessageType, number> = {
  config: 6_000_000,
  offers: 6_000_000,
  keys: 32_000,
  final: 8_000,
  ask: 8_000,
  visit: 8_000,
  price: 8_000,
  gave: 8_000,
  data: 100_000,
  pages: 8_000,
  sale: 8_000,
};
const typ = (t: MessageType) => `axp-${t}+jws`;
const seconds = () => Math.floor(Date.now() / 1000);
export class BadMessage extends Error {}

/** Signs one kind of message. The kind is inside the signature, so a receipt can never pass as an offer. */
export async function sign<T extends MessageType>(type: T, message: Message<T>, by: SigningKey): Promise<string> {
  const body = JSON.stringify(messages[type].parse(message));
  return new CompactSign(new TextEncoder().encode(body)).setProtectedHeader({ alg: 'EdDSA', typ: typ(type), kid: by.kid }).sign(by.key);
}

async function open<T extends MessageType>(type: T, jws: string, publicX: string): Promise<Message<T>> {
  const key = await importJWK({ kty: 'OKP', crv: 'Ed25519', x: publicX }, 'EdDSA');
  let body: unknown;
  try {
    body = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
        (await compactVerify(jws, key, { algorithms: ['EdDSA'] })).payload,
      ),
    );
  } catch {
    throw new BadMessage('bad signature');
  }
  const parsed = messages[type].safeParse(body);
  if (!parsed.success) throw new BadMessage(`bad ${type}: ${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}`);
  return parsed.data as Message<T>;
}
/** Not trusted yet: only used to refuse early and to choose which key to try. */
function headerOf(type: MessageType, jws: string): string {
  if (jws.length > LARGEST[type]) throw new BadMessage('too long');
  let header: { typ?: string; kid?: string };
  try {
    header = decodeProtectedHeader(jws);
  } catch {
    throw new BadMessage('bad signature');
  }
  if (header.typ !== typ(type)) throw new BadMessage('wrong kind of message');
  return header.kid ?? '';
}

type Signed = Exclude<MessageType, 'keys'>;
/** What the receiver must already know. Without it a real message meant for someone else, or an old one, would pass. */
export type Expected<T extends Signed> = T extends 'offers' | 'config'
  ? { siteId: string; minVersion: number }
  : T extends 'visit' | 'data' | 'pages'
    ? { siteId: string }
    : T extends 'price'
      ? { siteId: string; visit: string }
      : T extends 'ask' | 'gave'
        ? { siteId: string; openId: string }
        : { openId: string };
const MUST_MATCH: Record<Signed, string[]> = {
  offers: ['siteId'],
  config: ['siteId'],
  visit: ['siteId'],
  price: ['siteId', 'visit'],
  gave: ['siteId', 'openId'],
  data: ['siteId'],
  pages: ['siteId'],
  ask: ['siteId', 'openId'],
  final: ['openId'],
  sale: ['openId'],
};

async function check<T extends Signed>(type: T, jws: string, keys: KeyList, expected: Expected<T>, now: number): Promise<Message<T>> {
  const kid = headerOf(type, jws);
  const key = keys.find((k) => k.kid === kid);
  if (!key) throw new BadMessage('unknown key');
  if (key.revoked) throw new BadMessage('key was withdrawn');
  if (!key.signs.includes(type)) throw new BadMessage(`this key may not sign ${type}`);
  if (now < key.notBefore || now >= key.notAfter) throw new BadMessage('key out of date');
  const message = await open(type, jws, key.x);
  // Every kind names what it must match. A caller that leaves it out gets a refusal, never a pass.
  const want = expected as Record<string, unknown>;
  for (const field of MUST_MATCH[type])
    if (typeof want[field] !== 'string' || (message as Record<string, unknown>)[field] !== want[field])
      throw new BadMessage('meant for someone else');
  if ('version' in message && !(message.version >= (want.minVersion as number))) throw new BadMessage('older than one already seen');
  const written = 'paidAt' in message ? message.paidAt : 'at' in message ? message.at : 'issuedAt' in message ? message.issuedAt : null;
  if (written !== null && (written < key.notBefore || written >= key.notAfter || written > now + 60))
    throw new BadMessage('key was not valid when this was signed');
  if ('exp' in message && (now >= message.exp || now < message.iat - 5)) throw new BadMessage('out of date');
  if ('expiresAt' in message && now >= message.expiresAt) throw new BadMessage('out of date');
  return message;
}

/** The public key of whoever signed this. Only for a message that `verify` took with the same keys: the name in it alone proves nothing. */
export const signerOf = (type: Signed, jws: string, keys: KeyList) => keys.find((k) => k.kid === headerOf(type, jws))?.x;

/** For acting on a message: signature, kind, shape, meant for us, not older than what we have, and a key in date right now. */
export const verify = <T extends Signed>(type: T, jws: string, keys: KeyList, expected: Expected<T>, now = seconds()) =>
  check(type, jws, keys, expected, now);

/** The keys of someone who is not AXP: a publisher's paywall or an advertiser's signer has one key, for one kind of paper. */
export const oneKey = (kid: string, signs: 'sale' | 'visit' | 'price' | 'gave' | 'data' | 'pages', x: string): KeyList => [
  { kid, signs: [signs], x, notBefore: 1, notAfter: Number.MAX_SAFE_INTEGER, revoked: false },
];

/** AXP's list of public keys, checked against the root key built into a publisher's or signer's Worker. */
export async function verifyKeys(jws: string, rootPublicKey: string, minVersion: number, now = seconds()): Promise<Message<'keys'>> {
  headerOf('keys', jws);
  const list = await open('keys', jws, rootPublicKey);
  if (!(list.version >= minVersion)) throw new BadMessage('older than one already seen');
  if (now >= list.expiresAt) throw new BadMessage('out of date');
  return list;
}

/** A private key as a Worker keeps it in its settings: the key itself and its id. */
export async function readSigningKey(privateJwk: string): Promise<SigningKey> {
  const jwk = JSON.parse(privateJwk) as { kid?: string };
  if (!jwk.kid) throw new Error('key has no id');
  return { kid: jwk.kid, key: (await importJWK(jwk, 'EdDSA')) as CryptoKey };
}
/** For setup scripts and tests. */
export async function newKey(kid: string): Promise<{ signing: SigningKey; x: string; privateJwk: string }> {
  const pair = await generateKeyPair('EdDSA', { extractable: true });
  const { x } = await exportJWK(pair.publicKey);
  return {
    signing: { kid, key: pair.privateKey },
    x: x as string,
    privateJwk: JSON.stringify({ ...(await exportJWK(pair.privateKey)), kid }),
  };
}
