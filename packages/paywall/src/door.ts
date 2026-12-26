// The door of the data page in a program that AXP installed: passkeys, and once the wallet that gets the money.
// AXP can let nobody in. It hears that the first device came in, and can fetch the wallet's signature from then, to know whose wallet it is. Only its rules stand here; how it is reached stands in data.ts.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { doorProof, type Store, DOOR_LASTS as TEN } from '@axp/core';
import { type Address, isSignedBy } from '@axp/solana';
import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { decodeAttestationObject } from '@simplewebauthn/server/helpers';
import { z } from 'zod';
import { APART, NOBODY, next, type Taken, unsureUntil } from './taken.ts'; // biome-ignore format: one list

const MINUTE = 60_000;
const FIVE = 5 * MINUTE;
export const SESSION = 12 * 60 * MINUTE;
const DEVICES = 20;
const SESSIONS = 20;
/** The kinds of key that passkeys have: ES256, EdDSA, and RS256 on older Windows. */
const KINDS = [-7, -8, -257];

export interface Device {
  id: string;
  /** The passkey's own number and public key. */
  passkey: string;
  key: string;
  person: string;
  label: string;
  at: number;
}
interface Session {
  device: string;
  until: number;
}
/** Who is at the page. `person` is a random number: two people with one name must not share a draft. */
export interface Person {
  person: string;
  device: string;
  session: string;
}
export interface Outside {
  now(): number;
  /** The one address of the data page, as the browser writes it. */
  origin: string;
  /** What the first person is called until they write something else. Comes with the install. */
  person: string;
  /** The setting that begins again when it changes to a word that never stood there. */
  word: string;
  ends: readonly [number, number];
  /** One question to Cloudflare with the key of the install. Only the number of the answer; 0 for none. */
  askCloudflare(): Promise<number>;
  /** The wallet that gets the money, as the readers' part has it. Null where that part doesn't use this door. */
  payTo(): Promise<Address | null>;
  /** What AXP says when it asks for the wallet's signature. Empty: nobody gets it. */
  axp: string;
  /** The first device is in, and the signature lies ready for AXP. */
  entered(): Promise<void>;
}
export type Said = { code: string; [more: string]: unknown };
/** `cookie`: a new session, or "" to end it. */
export interface Answer {
  said: Said;
  cookie?: string;
}

const b64 = z.string().regex(/^[A-Za-z0-9_-]{1,12000}$/);
const answer = z.strictObject({
  id: b64, rawId: b64, type: z.literal('public-key'),
  response: z.strictObject({ clientDataJSON: b64, authenticatorData: b64, signature: b64, userHandle: b64.optional() }),
}); // biome-ignore format: one list
const made = z.strictObject({
  id: b64,
  rawId: b64,
  type: z.literal('public-key'),
  response: z.strictObject({ clientDataJSON: b64, attestationObject: b64 }),
});
/** Something to read, and no control characters. The two joiners belong to Persian, Hindi and many emoji. */
const label = z
  .string()
  .trim()
  .max(60)
  .regex(/^(?=.*[^\p{C}\s])(?:[^\p{C}]|\u200c|\u200d)+$/u);
const ASKS = {
  state: z.strictObject({}),
  first: z.strictObject({}),
  first_text: z.strictObject({ made }),
  first_in: z.strictObject({
    ticket: z.string().max(12_000),
    signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
    answer,
    label,
  }),
  sign_in: z.strictObject({}),
  in: z.strictObject({ answer }),
  out: z.strictObject({}),
  devices: z.strictObject({}),
  /** Another name for the person, or for one of their devices. */
  rename: z.strictObject({ name: label, device: z.uuid().optional() }),
  add: z.strictObject({}),
  add_make: z.strictObject({ answer }),
  add_in: z.strictObject({ made, label }),
  remove: z.strictObject({ device: z.uuid() }),
  remove_in: z.strictObject({ device: z.uuid(), answer }),
  /** AXP fetches the wallet's signature, with a word that only the two of us know. */
  proof: z.strictObject({ word: b64 }),
};
type Asks = { [K in keyof typeof ASKS]: z.output<(typeof ASKS)[K]> };
/** Before a new passkey is written down it exists only in this, sealed, at the person's browser. So strangers can't fill our storage. */
const ticketShape = z.strictObject({ passkey: b64, key: b64, nonce: z.string(), at: z.number(), epoch: z.number() });
type Ticket = z.output<typeof ticketShape>;
/** What the wallet signed for the first device: everything that the text is made from, but for what AXP knows itself. */
interface Proof {
  nonce: string;
  at: number;
  request: string;
  signature: string;
}

const hash = (x: string | Uint8Array) => createHash('sha256').update(x).digest();
const random = (bytes: number) => randomBytes(bytes).toString('base64url');
/** Our page is never inside another one. The package lets a foreign frame pass when the browser doesn't name the page around it. */
const framed = (clientDataJSON: string) =>
  (JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString()) as { crossOrigin?: unknown }).crossOrigin === true;
const NO: Answer = { said: { code: 'no' } };

const fingerprint = (o: { passkey: string; key: string }) => hash(`${o.passkey}.${o.key}`).toString('hex');

export class Doorman {
  readonly #kv: Store;
  readonly #out: Outside;
  constructor(kv: Store, out: Outside) {
    this.#kv = kv;
    this.#out = out;
    // Whoever may change the settings at Cloudflare owns everything here anyway. So another word there throws everybody out.
    // Only a new word does: an update may bring an old one back, or lose the setting, and nobody meant anything by it.
    const words = kv.get<string[]>('words') ?? [];
    const fresh = !!out.word && !words.includes(out.word);
    if (fresh && words.length) {
      kv.delete('devices');
      kv.delete('sessions');
      kv.delete('used');
      kv.put('epoch', this.#epoch + 1);
    }
    if (fresh) kv.put('words', [...words, out.word]);
    if (!kv.get('seal')) kv.put('seal', new Uint8Array(randomBytes(32)));
    if (!kv.get('user')) kv.put('user', random(32));
  }
  get #epoch() {
    return this.#kv.get<number>('epoch') ?? 0;
  }
  get #devices() {
    return this.#kv.get<Device[]>('devices') ?? [];
  }
  get #taken() {
    return this.#kv.get<Taken>('taken') ?? NOBODY;
  }
  #sessions() {
    const now = this.#out.now();
    return Object.fromEntries(Object.entries(this.#kv.get<Record<string, Session>>('sessions') ?? {}).filter(([, s]) => s.until > now));
  }

  // --- challenges. They carry their time, their purpose and our seal, so nothing is kept when one is given out.
  #seal = (text: string) => createHmac('sha256', this.#kv.get<Uint8Array>('seal') as Uint8Array).update(text).digest('base64url'); // biome-ignore format: one line
  #sealed(text: string, seal: string) {
    const [a, b] = [Buffer.from(this.#seal(text)), Buffer.from(seal)];
    return a.length === b.length && timingSafeEqual(a, b);
  }
  #challenge(purpose: string, lasts = FIVE): string {
    const text = [purpose, this.#epoch, this.#out.now() + lasts, random(16)].join(' ');
    return Buffer.from(`${text} ${this.#seal(`challenge ${text}`)}`).toString('base64url');
  }
  /** Is this a challenge of ours, for exactly this, still good and not used? */
  #ours(challenge: string, purpose: string): boolean {
    const parts = Buffer.from(challenge, 'base64url').toString().split(' ');
    const [what, epoch, until, , seal = ''] = parts;
    if (parts.length !== 5 || !this.#sealed(`challenge ${parts.slice(0, 4).join(' ')}`, seal)) return false;
    return what === purpose && Number(epoch) === this.#epoch && Number(until) > this.#out.now() && !Object.hasOwn(this.#kv.get<object>('used') ?? {}, challenge);
  } // biome-ignore format: long lines
  /** Asked again after the check, which takes a moment: of two answers at the same time only one counts. Only good answers get here, so strangers can't fill it. */
  #use(challenge: string, purpose: string): boolean {
    if (!this.#ours(challenge, purpose)) return false;
    const now = this.#out.now();
    const used = Object.entries(this.#kv.get<Record<string, number>>('used') ?? {}).filter(([, until]) => until > now);
    this.#kv.put('used', Object.fromEntries([...used, [challenge, now + TEN]]));
    return true;
  }

  // --- passkeys. The package checks type, address, challenge, frame, presence, recognition and signature.
  get #here() {
    return { expectedOrigin: this.#out.origin, expectedRPID: new URL(this.#out.origin).hostname, requireUserVerification: true };
  }
  /** The challenge that a right answer of this passkey was made for, or null. */
  async #answered(o: Asks['in']['answer'], device: Pick<Device, 'passkey' | 'key'>, purpose: string): Promise<string | null> {
    if (o.id !== device.passkey) return null;
    let challenge = '';
    try {
      if (framed(o.response.clientDataJSON)) return null;
      const r = await verifyAuthenticationResponse({
        ...this.#here,
        response: { ...o, clientExtensionResults: {} } as AuthenticationResponseJSON,
        expectedChallenge: (c) => {
          challenge = c;
          return this.#ours(c, purpose);
        },
        // Passkeys that travel between devices always count zero, so the counter says nothing here.
        credential: { id: device.passkey, publicKey: new Uint8Array(Buffer.from(device.key, 'base64url')), counter: 0 },
      });
      return r.verified ? challenge : null;
    } catch {
      return null; // it quotes what was sent
    }
  }
  /** A new passkey that a browser made for this purpose, or null. */
  async #isMade(o: Asks['add_in']['made'], purpose: string): Promise<{ passkey: string; key: string; challenge: string } | null> {
    let challenge = '';
    try {
      if (framed(o.response.clientDataJSON)) return null;
      // We ask for no certificate of the device. Whoever sends one all the same would make the package read it, and it may fetch an address that stands in it.
      const sent = decodeAttestationObject(new Uint8Array(Buffer.from(o.response.attestationObject, 'base64url')));
      const kind = sent.get('fmt');
      if (kind !== 'none' && !(kind === 'packed' && !sent.get('attStmt').get('x5c'))) return null;
      const r = await verifyRegistrationResponse({
        ...this.#here,
        response: { ...o, clientExtensionResults: {} } as RegistrationResponseJSON,
        expectedChallenge: (c) => {
          challenge = c;
          return this.#ours(c, purpose);
        },
        supportedAlgorithmIDs: KINDS,
      });
      if (!r.verified || r.registrationInfo.credential.id !== o.id) return null;
      return { passkey: o.id, key: Buffer.from(r.registrationInfo.credential.publicKey).toString('base64url'), challenge };
    } catch {
      return null;
    }
  }
  #text = (t: Ticket, payTo: string) => doorProof({ origin: this.#out.origin, payTo, nonce: t.nonce, at: t.at, request: fingerprint(t) });
  /** What the browser needs to make one. The same number of the user each time, so that a new passkey takes the place of a dead one. */
  #toMake = (purpose: string) => ({
    challenge: this.#challenge(purpose),
    user: this.#kv.get<string>('user'),
    kinds: KINDS,
    not: this.#devices.map((d) => d.passkey),
  });

  #letIn(device: Device): string {
    const token = random(32);
    const all = Object.entries(this.#sessions()).sort(([, a], [, b]) => a.until - b.until).slice(1 - SESSIONS); // biome-ignore format: one line
    this.#kv.put(
      'sessions',
      Object.fromEntries([...all, [hash(token).toString('hex'), { device: device.id, until: this.#out.now() + SESSION }]]),
    );
    return token;
  }
  #write(o: Pick<Device, 'passkey' | 'key' | 'person' | 'label'>): Device {
    const device = { id: crypto.randomUUID(), at: this.#out.now(), ...o };
    this.#kv.put('devices', [...this.#devices, device]);
    return device;
  }
  /** Whose session is this? Null for everybody else. */
  who(token: string): Person | null {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const session = hash(token).toString('hex');
    const s = this.#sessions()[session];
    const d = s && this.#devices.find((x) => x.id === s.device);
    return d ? { person: d.person, device: d.id, session } : null;
  }
  /** The same, for the pages: only while the readers' part uses this door. Somebody may have changed to Cloudflare's login since. */
  async inside(token: string): Promise<Person | null> {
    return (await this.#out.payTo()) ? this.who(token) : null;
  }
  /** Names for the history. Those from before a new beginning stay. */
  names = (): Record<string, string> => this.#kv.get<Record<string, string>>('names') ?? {};

  /** Asks Cloudflare whether the key of the install still works. Only when somebody comes, and at most once in five seconds. */
  async #look(): Promise<Taken> {
    const now = this.#out.now();
    if (this.#taken.state === 'taken' || Math.abs(now - (this.#kv.get<number>('asked') ?? 0)) < APART) return this.#taken;
    this.#kv.put('asked', now);
    const status = await this.#out.askCloudflare();
    const t = next(this.#taken, status, this.#out.now(), this.#out.ends);
    this.#kv.put('taken', t);
    return t;
  }

  /** One question of the page. Any fault gives the same answer. */
  async ask(what: string, body: string, token: string): Promise<Answer> {
    if (!Object.hasOwn(ASKS, what)) return NO;
    const name = what as keyof typeof ASKS;
    let o: unknown;
    try {
      const read = ASKS[name].safeParse(JSON.parse(body));
      if (!read.success) return NO;
      o = read.data;
    } catch {
      return NO;
    }
    if (name === 'state') return this.#state(token);
    if (this.#taken.state !== 'taken') return { said: { code: 'not_taken' } };
    if (!(await this.#out.payTo())) return { said: { code: 'not_ready' } };
    return (this.#do[name] as (o: unknown, me: Person | null) => Promise<Answer> | Answer)(o, this.who(token));
  }
  /** The same for everybody who isn't in. The wallet is named only while it counts, and is public then as ever: the readers' part says it to anybody. */
  async #state(token: string): Promise<Answer> {
    const { state } = await this.#look();
    const payTo = await this.#out.payTo();
    // Times that are no times: we would never see the takeover. The installer meets this word before it shows the link.
    if (!payTo || !this.#out.ends.every((x) => x > 0)) return { said: { code: 'not_ready' } };
    const me = this.who(token);
    const first = state === 'taken' && !this.#devices.length;
    const knownBy = state === 'taken' ? null : unsureUntil(this.#out.now(), this.#out.ends);
    return { said: { code: 'ok', state, in: !!me, first, ...(first ? { payTo } : {}), ...(knownBy ? { knownBy } : {}) } };
  }
  readonly #do: { [K in Exclude<keyof Asks, 'state'>]: (o: Asks[K], me: Person | null) => Promise<Answer> | Answer } = {
    // --- the first device. The wallet counts only while there is none.
    first: () => (this.#devices.length ? NO : { said: { code: 'ok', ...this.#toMake('first') } }),
    first_text: async (o) => {
      const payTo = await this.#out.payTo();
      const m = await this.#isMade(o.made, 'first');
      if (!m || !payTo || this.#devices.length) return NO;
      const t: Ticket = { passkey: m.passkey, key: m.key, nonce: randomBytes(16).toString('hex'), at: this.#out.now(), epoch: this.#epoch };
      const text = Buffer.from(JSON.stringify(t)).toString('base64url');
      return { said: { code: 'ok', text: this.#text(t, payTo), ticket: `${text}.${this.#seal(`ticket ${text}`)}`, challenge: this.#challenge(`first/${fingerprint(t)}`, TEN) } };
    },
    first_in: async (o) => {
      const [text = '', seal = ''] = o.ticket.split('.');
      if (!this.#sealed(`ticket ${text}`, seal)) return NO;
      const t = ticketShape.parse(JSON.parse(Buffer.from(text, 'base64url').toString()));
      const payTo = await this.#out.payTo();
      if (!payTo) return NO;
      // The text is written again from what we know ourselves. What was sent is only the signature.
      const signed = await isSignedBy(payTo, this.#text(t, payTo), Buffer.from(o.signature, 'base64'));
      const purpose = `first/${fingerprint(t)}`;
      const challenge = await this.#answered(o.answer, t, purpose);
      // From here on nothing waits, so of two at the same time only one gets in.
      if (!signed || !challenge || this.#devices.length || t.epoch !== this.#epoch || this.#out.now() >= t.at + TEN || !this.#use(challenge, purpose)) return NO;
      const person = crypto.randomUUID();
      this.#kv.put('names', { ...this.names(), [person]: this.#out.person });
      this.#kv.put<Proof>('proof', { nonce: t.nonce, at: t.at, request: fingerprint(t), signature: o.signature });
      const cookie = this.#letIn(this.#write({ passkey: t.passkey, key: t.key, person, label: o.label }));
      await this.#out.entered().catch(() => {}); // AXP comes by itself as well, only later
      return { said: { code: 'ok' }, cookie };
    },

    proof: ({ word }) => {
      const [a, b] = [hash(word), hash(this.#out.axp)]; // of one length, so the comparison says nothing about the word
      const proof = this.#kv.get<Proof>('proof');
      return this.#out.axp && timingSafeEqual(a, b) && proof ? { said: { code: 'ok', proof } } : NO;
    },

    // --- every other time
    sign_in: () => ({ said: { code: 'ok', challenge: this.#challenge('in') } }),
    in: async (o) => {
      const device = this.#devices.find((d) => d.passkey === o.answer.id);
      const challenge = device && (await this.#answered(o.answer, device, 'in'));
      if (!challenge || !this.#devices.some((d) => d.id === device.id) || !this.#use(challenge, 'in')) return NO;
      return { said: { code: 'ok' }, cookie: this.#letIn(device) };
    },
    out: (_, me) => {
      if (me) this.#kv.put('sessions', Object.fromEntries(Object.entries(this.#sessions()).filter(([k]) => k !== me.session)));
      return { said: { code: 'ok' }, cookie: '' };
    },

    // --- devices. Adding and removing ask for the fingerprint again, and an answer given for one thing never does another.
    devices: (_, me) =>
      me ? { said: { code: 'ok', devices: this.#mine(me).map(({ id, label, at }) => ({ id, label, at, this: id === me.device })) } } : NO,
    rename: (o, me) => {
      if (!me || (o.device && !this.#mine(me).some((d) => d.id === o.device))) return NO;
      if (o.device) this.#kv.put('devices', this.#devices.map((d) => (d.id === o.device ? { ...d, label: o.name } : d)));
      else this.#kv.put('names', { ...this.names(), [me.person]: o.name });
      return { said: { code: 'ok' } };
    },
    add: (_, me) => (me ? { said: { code: 'ok', challenge: this.#challenge(`add/${me.session}`), with: this.#mine(me).map((d) => d.passkey) } } : NO),
    add_make: async (o, me) => {
      if (!me || !(await this.#again(o.answer, me, `add/${me.session}`))) return NO;
      if (this.#devices.length >= DEVICES) return { said: { code: 'too_many' } };
      return { said: { code: 'ok', ...this.#toMake(`make/${me.session}`) } };
    },
    add_in: async (o, me) => {
      const purpose = me ? `make/${me.session}` : '';
      const m = me && (await this.#isMade(o.made, purpose));
      if (!m || !this.#still(me) || this.#devices.length >= DEVICES || this.#devices.some((d) => d.passkey === m.passkey) || !this.#use(m.challenge, purpose)) return NO;
      this.#write({ passkey: m.passkey, key: m.key, person: me.person, label: o.label });
      return { said: { code: 'ok' } };
    },
    remove: (o, me) =>
      me && this.#mine(me).some((d) => d.id === o.device)
        ? { said: { code: 'ok', challenge: this.#challenge(`remove/${o.device}/${me.session}`), with: this.#mine(me).map((d) => d.passkey) } }
        : NO,
    remove_in: async (o, me) => {
      if (!me || !(await this.#again(o.answer, me, `remove/${o.device}/${me.session}`)) || !this.#mine(me).some((d) => d.id === o.device)) return NO;
      if (this.#mine(me).length < 2) return { said: { code: 'last' } }; // nobody could ever get in again without Cloudflare
      this.#kv.put('devices', this.#devices.filter((d) => d.id !== o.device));
      this.#kv.put('sessions', Object.fromEntries(Object.entries(this.#sessions()).filter(([, s]) => s.device !== o.device)));
      return { said: { code: 'ok' }, ...(o.device === me.device ? { cookie: '' } : {}) };
    },
  }; // biome-ignore format: one step a line
  #mine = (me: Person) => this.#devices.filter((d) => d.person === me.person);
  /** Checking takes a moment. Somebody may have been thrown out in it. */
  #still = (me: Person) => me.session in this.#sessions() && this.#devices.some((d) => d.id === me.device);
  async #again(o: Asks['in']['answer'], me: Person, purpose: string): Promise<boolean> {
    const device = this.#mine(me).find((d) => d.passkey === o.id);
    const challenge = device && (await this.#answered(o, device, purpose));
    return !!challenge && this.#still(me) && this.#mine(me).some((d) => d.id === device.id) && this.#use(challenge, purpose);
  }
}
