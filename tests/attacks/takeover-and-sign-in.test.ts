// The door of a program that AXP installed: its rules, with a clock of ours. How it stands in
// Cloudflare's runtime is in sign-in-page.test.ts.

import { doorProof } from '@axp/core';
import type { Address } from '@axp/solana';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Doorman, type Said } from '../../packages/paywall/src/door.ts';
import { APART, NOBODY, next, type Taken } from '../../packages/paywall/src/taken.ts';
import { Passkey, TestWallet, type Wrong } from '../authenticator.ts';

/** How often the package was asked to read a new passkey. What we refuse ourselves never gets there. */
const read = vi.hoisted(() => ({ times: 0 }));
vi.mock(import('../../packages/paywall/node_modules/@simplewebauthn/server/esm/index.js'), async (original) => {
  const real = await original();
  const verifyRegistrationResponse: typeof real.verifyRegistrationResponse = (o) => {
    read.times++;
    return real.verifyRegistrationResponse(o);
  };
  return { ...real, verifyRegistrationResponse };
});

const ORIGIN = 'https://axp-7f3a-data.beans.workers.dev';
const [SECOND, MINUTE, HOUR] = [1_000, 60_000, 3_600_000];
const START = Date.parse('2026-12-25T10:00:00Z');
const WORD = 'what-only-axp-knows';
const ENDS = [START + HOUR, START + HOUR + 5 * MINUTE] as const;
afterEach(() => vi.unstubAllGlobals());

function program(o: { taken?: boolean; ends?: readonly [number, number] } = {}) {
  const kept = new Map<string, unknown>();
  const store = { get: <T>(k: string) => structuredClone(kept.get(k)) as T | undefined, put: (k: string, v: unknown) => void kept.set(k, structuredClone(v)), delete: (k: string) => kept.delete(k) };
  const wallet = new TestWallet();
  const world = { now: START, status: 200, asked: 0, payTo: wallet.address as Address | null, word: '1', knocks: 0 };
  const build = () => new Doorman(store, {
    now: () => world.now, origin: ORIGIN, person: 'Maya', word: world.word, ends: o.ends ?? ENDS, payTo: async () => world.payTo,
    askCloudflare: async () => { world.asked++; return world.status; }, axp: WORD, entered: async () => { world.knocks++; throw new Error('AXP is silent'); },
  });
  let man = build();
  if (o.taken !== false) store.put('taken', { state: 'taken', refused: 3 });
  const ask = async (what: string, body: object = {}, token = ''): Promise<Said & { cookie?: string }> => {
    const a = await man.ask(what, JSON.stringify(body), token);
    return { ...a.said, ...(a.cookie === undefined ? {} : { cookie: a.cookie }) };
  };
  /** Changes of settings give a new object with the old storage, as at Cloudflare. */
  const again = (word = world.word) => { world.word = word; man = build(); };
  /** The whole first visit. Each step may go wrong. */
  const first = async (w: { key?: Passkey; make?: Wrong; use?: Wrong; user?: Passkey; signer?: TestWallet; text?: (t: string) => string; before?: () => unknown; } = {}) => {
    const key = w.key ?? new Passkey(ORIGIN);
    const made = key.make((await ask('first')).challenge as string, w.make);
    const t = await ask('first_text', { made });
    if (t.code !== 'ok') return { ...t, key, sent: {}, text: '' };
    const sent = { ticket: t.ticket, signature: (w.signer ?? wallet).sign((w.text ?? ((x) => x))(t.text as string)), answer: (w.user ?? key).use(t.challenge as string, w.use), label: 'Mac' };
    await w.before?.();
    return { ...(await ask('first_in', sent)), key, sent, text: t.text as string };
  };
  const signIn = async (key: Passkey, w: Wrong = {}) => ask('in', { answer: key.use((await ask('sign_in')).challenge as string, w) });
  const add = async (token: string, by: Passkey, key: Passkey, w: Wrong = {}) => {
    const n = await ask('add_make', { answer: by.use((await ask('add', {}, token)).challenge as string) }, token);
    return n.code === 'ok' ? ask('add_in', { made: key.make(n.challenge as string, w), label: 'Phone' }, token) : n;
  };
  const list = async (token: string) => (await ask('devices', {}, token)).devices as { id: string; label: string; this: boolean }[];
  return { world, store, kept, wallet, ask, again, first, signIn, add, list, who: (t: string) => man.who(t), names: () => man.names() };
} // biome-ignore format: a small world
const NO = { code: 'no' };
/** A program with one device, and who is in. */
async function inside() {
  const p = program();
  const { cookie = '', key } = await p.first();
  expect(cookie).toHaveLength(43);
  return { ...p, token: cookie, key };
}

describe('has it been taken over?', () => {
  const knownAfter = (all: number[], at = START, from: Taken = NOBODY) => all.reduce((s, status) => next(s, status, at, ENDS), from);
  test('only a key that worked and is refused three times in a row', () => {
    expect(knownAfter([200, 401, 401]).state).toBe('waiting');
    expect(knownAfter([200, 401, 401, 401]).state).toBe('taken');
    expect(knownAfter([200, 401, 401, 200, 401, 401]).state).toBe('waiting');
  });
  test('near the end it says by when it will know, and nothing before that', async () => {
    const p = program({ taken: false });
    expect((await p.ask('state')).knownBy).toBeUndefined();
    p.world.now = ENDS[0] - 2 * MINUTE + 1;
    expect((await p.ask('state')).knownBy).toBe(ENDS[1] + 30 * MINUTE);
    Object.assign(p.world, { now: ENDS[1] + 30 * MINUTE + 1, status: 401 });
    const after = await p.ask('state');
    expect([after.state, after.knownBy]).toEqual(['taken', undefined]);
  });
  test('a fresh key that is refused was never taken', () => expect(knownAfter([401, 401, 401, 401, 401]).state).toBe('new'));
  test('403, 404, 429, 500 and silence are no takeover', () => {
    for (const s of [403, 404, 429, 500, 503, 302, 0]) expect([s, knownAfter([200, s, s, s, s]).state]).toEqual([s, 'waiting']);
  });
  test('the end of the key is no takeover; who is still here long after it was taken', () => {
    for (const at of [ENDS[0] - 2 * MINUTE + 1, ENDS[0], ENDS[1], ENDS[1] + 30 * MINUTE]) expect(knownAfter([401, 401, 401], at, { state: 'waiting', refused: 2 }).state).toBe('waiting');
    expect(knownAfter([401], ENDS[0] - 2 * MINUTE, { state: 'waiting', refused: 2 }).state).toBe('taken');
    for (const from of [NOBODY, { state: 'waiting', refused: 0 } as const]) expect(knownAfter([401], ENDS[1] + 30 * MINUTE + 1, from).state).toBe('taken');
    expect(next({ state: 'waiting', refused: 0 }, 401, ENDS[0] + 31 * MINUTE, [ENDS[1], ENDS[0]]).state).toBe('waiting');
  });
  test('long after the end: only an answer that refuses the key says it was taken, never a key that still works, and no silence', () => {
    const late = ENDS[1] + 31 * MINUTE;
    for (const s of [200, 0, 404, 429, 500, 503, 302]) expect([s, knownAfter([s, s, s, s], late, { state: 'waiting', refused: 0 }).state]).toEqual([s, 'waiting']);
    for (const s of [401, 403]) expect([s, knownAfter([200, 0, s], late).state]).toEqual([s, 'taken']);
  }); // biome-ignore format: long lines
  test('taken never goes back', () => expect(knownAfter([200, 200, 401], START, { state: 'taken', refused: 3 }).state).toBe('taken'));
  test('asks at most once in five seconds, and never again once it is known', async () => {
    const p = program({ taken: false });
    await Promise.all(Array.from({ length: 20 }, () => p.ask('state')));
    expect(p.world.asked).toBe(1);
    expect(await p.ask('state')).toEqual({ code: 'ok', state: 'waiting', in: false, first: false });
    p.world.status = 401;
    for (let i = 0; i < 3; i++) {
      p.world.now += APART;
      await p.ask('state');
    }
    expect(p.world.asked).toBe(4);
    expect(await p.ask('state')).toMatchObject({ state: 'taken', first: true, payTo: p.wallet.address });
    p.world.now += HOUR;
    await p.ask('state');
    expect(p.world.asked).toBe(4);
  });
  test('before it nobody gets in, also not with everything right', async () => {
    const p = program({ taken: false });
    const whole = program();
    const { sent } = await whole.first();
    for (const what of ['first', 'first_text', 'first_in', 'sign_in', 'in', 'add', 'devices']) expect(await p.ask(what, what === 'first_in' ? sent : what === 'first_text' ? { made: new Passkey(ORIGIN).make('x') } : what === 'in' ? { answer: new Passkey(ORIGIN).use('x') } : {})).toEqual({ code: 'not_taken' });
    expect(p.kept.get('devices')).toBeUndefined();
  });
  test('times that are none, or a readers’ part that doesn’t use this door: not ready', async () => {
    expect(await program({ taken: false, ends: [Number.NaN, ENDS[1]] }).ask('state')).toEqual({ code: 'not_ready' });
    expect(next({ state: 'waiting', refused: 2 }, 401, START, [Number.NaN, ENDS[1]]).state).toBe('waiting');
    const p = program();
    p.world.payTo = null;
    expect(await p.ask('state')).toEqual({ code: 'not_ready' });
    expect((await p.first()).code).toBe('not_ready');
  });
}); // biome-ignore format: long lines

describe('the first device', () => {
  test('AXP hears that somebody is in, and gets the signature only with the right word', async () => {
    const p = program();
    const word = (w: string) => p.ask('proof', { word: w });
    expect(await word(WORD)).toEqual(NO); // nobody has signed yet
    const { text, sent } = await p.first();
    expect(p.world.knocks).toBe(1); // AXP was silent, and the owner is in all the same
    const { proof } = (await word(WORD)) as unknown as { proof: { nonce: string; at: number; request: string; signature: string } };
    const { signature, ...rest } = proof;
    expect(doorProof({ ...rest, origin: ORIGIN, payTo: p.wallet.address })).toBe(text);
    expect(signature).toBe((sent as { signature: string }).signature);
    for (const wrong of ['', 'x', `${WORD}x`, WORD.slice(0, -1)]) expect(await word(wrong)).toEqual(NO);
    p.again('2'); // begun again: a signature from before is still one of the owner
    expect(await word(WORD)).toMatchObject({ code: 'ok' });
  });
  test('wallet and passkey together let it in, and the wallet is not named any more', async () => {
    const p = await inside();
    expect(p.who(p.token)).toMatchObject({ person: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(Object.values(p.names())).toEqual(['Maya']);
    expect(await p.ask('state')).toEqual({ code: 'ok', state: 'taken', in: false, first: false });
    expect(await p.ask('state', {}, p.token)).toMatchObject({ in: true });
    expect(await p.first()).toMatchObject(NO);
  });
  test('the text is what wallets know, and says everything it counts for', async () => {
    const p = program();
    const { text } = await p.first();
    expect((text as string).split('\n')).toEqual([
      'axp-7f3a-data.beans.workers.dev wants you to sign in with your Solana account:', p.wallet.address, '', 'Let this device into the data page of my AXP program, and show AXP that this wallet is mine. This moves no money.', '',
      `URI: ${ORIGIN}`, 'Version: 1', 'Chain ID: devnet', expect.stringMatching(/^Nonce: [0-9a-f]{32}$/), 'Issued At: 2026-12-25T10:00:00.000Z', 'Expiration Time: 2026-12-25T10:10:00.000Z', expect.stringMatching(/^Request ID: [0-9a-f]{64}$/),
    ]);
  });
  test.each([
    ['another wallet', { signer: new TestWallet() }],
    ['another text about the same wallet', { text: (t: string) => `This wallet is mine: ${t.split('\n')[1]}` }],
    ['a text for another address', { text: (t: string) => t.replaceAll('axp-7f3a-data', 'axp-0000-data') }],
    ['a text for another passkey', { text: (t: string) => t.replace(/Request ID: .*/, `Request ID: ${'0'.repeat(64)}`) }],
    ['the answer of another passkey', { user: new Passkey(ORIGIN) }],
    ['made on another address', { make: { origin: 'https://evil.example' } }],
    ['made for the account’s name', { make: { rp: 'beans.workers.dev' } }],
    ['made without recognising the person', { make: { flags: 0x41 } }],
    ['made inside a foreign frame', { make: { crossOrigin: true } }],
    ['made with another kind of key', { key: new Passkey(ORIGIN, 'ES384') }],
    ['used without recognising the person', { use: { flags: 0x01 } }],
  ] as [string, Parameters<ReturnType<typeof program>['first']>[0]][])('not: %s', async (_, w) => {
    const p = program();
    expect(await p.first(w)).toMatchObject(NO);
    expect(p.kept.get('devices')).toBeUndefined();
    expect((await p.first()).code).toBe('ok'); // and the place is still free
  });
  test('too late, or for a program that began again in the meantime', async () => {
    const p = program();
    expect(await p.first({ before: () => p.again('2') })).toMatchObject(NO);
    expect((await p.first()).code).toBe('ok');
  });
  test('of two at the same moment one gets in, and what was sent once is worth nothing later', async () => {
    const p = program();
    const sent: object[] = [];
    for (let i = 0; i < 2; i++) {
      const key = new Passkey(ORIGIN);
      const t = await p.ask('first_text', { made: key.make((await p.ask('first')).challenge as string) });
      sent.push({ ticket: t.ticket, signature: p.wallet.sign(t.text as string), answer: key.use(t.challenge as string), label: 'Mac' });
    }
    expect((await Promise.all(sent.map((s) => p.ask('first_in', s)))).map((r) => r.code).sort()).toEqual(['no', 'ok']);
    p.kept.delete('devices'); // even if the place were free again
    expect((await Promise.all(sent.map((s) => p.ask('first_in', s)))).map((r) => r.code).sort()).toEqual(['no', 'ok']);
  });
  test('a ticket that somebody wrote or changed', async () => {
    const p = program();
    const { sent } = await program().first();
    expect(await p.ask('first_in', sent)).toEqual(NO);
    expect(await p.ask('first_in', { ...sent, ticket: 'x' })).toEqual(NO);
  });
  test('ten minutes for the wallet, as the text says, and not one more', async () => {
    const p = program();
    expect((await p.first({ before: () => { p.world.now += 10 * MINUTE - 1; } })).code).toBe('ok');
    const q = program();
    expect((await q.first({ before: () => { q.world.now += 10 * MINUTE; } })).code).toBe('no');
  });
  test('an old ticket is not made young by a new challenge, nor by a new beginning', async () => {
    const p = program();
    const key = new Passkey(ORIGIN);
    const ticket = async () => p.ask('first_text', { made: key.make((await p.ask('first')).challenge as string) });
    const old = await ticket();
    const sent = async () => ({ ticket: old.ticket, signature: p.wallet.sign(old.text as string), answer: key.use((await ticket()).challenge as string), label: 'Mac' });
    p.world.now += 9 * MINUTE;
    const late = await sent();
    p.world.now += MINUTE;
    expect(await p.ask('first_in', late)).toEqual(NO);
    p.world.now -= 5 * MINUTE;
    p.again('2');
    expect(await p.ask('first_in', await sent())).toEqual(NO);
  });
  test('a passkey that brings a certificate is refused before anybody reads it, and nothing is fetched', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const p = program();
    read.times = 0;
    const x5c = () => new Map<string, unknown>([['x5c', [new Uint8Array(300)]], ['alg', -7], ['sig', new Uint8Array(70)]]);
    for (const kind of ['packed', 'fido-u2f', 'tpm', 'android-key', 'android-safetynet', 'apple']) expect([kind, (await p.first({ make: { statement: [kind, x5c()] } })).code]).toEqual([kind, 'no']);
    expect([fetched.mock.calls.length, read.times]).toEqual([0, 0]);
    expect((await p.first({ make: { statement: ['packed', new Map()] } })).code).toBe('ok'); // signed by the passkey itself: fine
    expect(read.times).toBeGreaterThan(0);
  });
}); // biome-ignore format: long lines

describe('signing in', () => {
  test.each(['ES256', 'EdDSA', 'RS256'] as const)('with a passkey of the kind %s', async (kind) => {
    const p = program();
    const { key } = await p.first({ key: new Passkey(ORIGIN, kind) });
    const { cookie = '' } = await p.signIn(key);
    expect(p.who(cookie)).not.toBeNull();
  });
  test('numbers of a signature that are short or padded', async () => {
    const p = await inside();
    for (let i = 0, short = 0; short < 3 && i < 2000; i++) {
      let length = 0;
      const said = await p.signIn(p.key, { signature: (s) => { length = s.length; return s; } });
      if (length < 70) short++;
      expect([length, said.code]).toEqual([length, 'ok']);
    }
  }, 30_000);
  test('a counter says nothing: passkeys that travel always count zero', async () => {
    const p = await inside();
    for (const counter of [9, 3, 0, 0]) expect((await p.signIn(p.key, { counter })).code).toBe('ok');
  });
  test.each([
    ['from another address', { origin: 'https://evil.example' }],
    ['from another Worker of the account', { origin: 'https://other.beans.workers.dev' }],
    ['without encryption', { origin: ORIGIN.replace('https', 'http') }],
    ['for the account’s name', { rp: 'beans.workers.dev' }],
    ['present but not recognised', { flags: 0x01 }],
    ['recognised but not present', { flags: 0x04 }],
    ['inside a foreign frame', { crossOrigin: true, topOrigin: 'https://evil.example' }],
    ['inside a foreign frame that is not named', { crossOrigin: true }],
    ['an answer of making one', { type: 'webauthn.create' }],
    ['a changed signature', { signature: (s: Buffer) => Buffer.concat([s.subarray(0, -1), Buffer.from([(s.at(-1) as number) ^ 1])]) }],
    ['no signature', { signature: () => Buffer.from([0]) }],
  ] as [string, Wrong][])('not: %s', async (_, w) => {
    const p = await inside();
    expect(await p.signIn(p.key, w)).toEqual(NO);
    expect((await p.signIn(p.key)).code).toBe('ok');
  });
  test('not: used twice, too late, for something else, with another passkey, with a challenge of somebody else', async () => {
    const p = await inside();
    const challenge = async (what: string, body = {}) => (await p.ask(what, body, p.token)).challenge as string;
    const answer = p.key.use(await challenge('sign_in'));
    expect((await Promise.all([p.ask('in', { answer }), p.ask('in', { answer })])).map((r) => r.code).sort()).toEqual(['no', 'ok']);
    expect(await p.ask('in', { answer })).toEqual(NO);
    const late = p.key.use(await challenge('sign_in'));
    p.world.now += 5 * MINUTE;
    expect(await p.ask('in', { answer: late })).toEqual(NO);
    for (const what of ['add', 'first']) expect([what, await p.ask('in', { answer: p.key.use((await challenge(what)) ?? '') })]).toEqual([what, NO]);
    const other = new Passkey(ORIGIN);
    expect(await p.ask('in', { answer: other.use(await challenge('sign_in')) })).toEqual(NO);
    expect(await p.ask('in', { answer: other.use(await challenge('sign_in'), { id: p.key.id }) })).toEqual(NO);
    const elsewhere = (await program().ask('sign_in')).challenge as string;
    for (const c of [elsewhere, '', 'x', Buffer.from('in 0 9999999999999 x y').toString('base64url')]) expect(await p.ask('in', { answer: p.key.use(c) })).toEqual(NO);
  });
  test('asking for challenges and failing leaves nothing in the storage', async () => {
    const p = await inside();
    const before = JSON.stringify([...p.kept]);
    for (let i = 0; i < 50; i++) await p.signIn(new Passkey(ORIGIN));
    for (let i = 0; i < 5; i++) await p.ask('sign_in');
    expect(JSON.stringify([...p.kept])).toBe(before);
  });
  test('nonsense is a no', async () => {
    const p = await inside();
    for (const what of ['', 'constructor', 'toString', '__proto__', 'state2']) expect(await p.ask(what)).toEqual(NO);
    for (const body of [null, [], { x: 1 }, { answer: null }, { answer: { id: 'x' } }]) expect(await p.ask('in', body as object)).toEqual(NO);
  });
}); // biome-ignore format: long lines

describe('sessions', () => {
  test('over after twelve hours, however much it was used', async () => {
    const p = await inside();
    for (let i = 0; i < 11; i++) { p.world.now += HOUR; expect(p.who(p.token)).not.toBeNull(); }
    p.world.now += HOUR - SECOND;
    expect(p.who(p.token)).not.toBeNull();
    p.world.now += SECOND;
    expect(p.who(p.token)).toBeNull();
    expect(await p.ask('devices', {}, p.token)).toEqual(NO);
  });
  test('signing out ends this one and no other; the word itself is never kept', async () => {
    const p = await inside();
    const { cookie: second = '' } = await p.signIn(p.key);
    expect(JSON.stringify([...p.kept])).not.toContain(p.token);
    expect(await p.ask('out', {}, p.token)).toEqual({ code: 'ok', cookie: '' });
    expect([p.who(p.token), p.who(second) === null]).toEqual([null, false]);
    expect([p.who(''), p.who('x'.repeat(43)), p.who('constructor')]).toEqual([null, null, null]);
  });
  test('no more than twenty at a time', async () => {
    const p = await inside();
    for (let i = 0; i < 20; i++) { p.world.now += SECOND; await p.signIn(p.key); }
    expect(Object.keys(p.kept.get('sessions') as object)).toHaveLength(20);
    expect(p.who(p.token)).toBeNull();
  });
}); // biome-ignore format: long lines

describe('devices', () => {
  test('a second one, for the same person, and both get in', async () => {
    const p = await inside();
    const phone = new Passkey(ORIGIN);
    expect(await p.add(p.token, p.key, phone)).toEqual({ code: 'ok' });
    const { cookie = '' } = await p.signIn(phone);
    expect(p.who(cookie)?.person).toBe(p.who(p.token)?.person);
    expect((await p.list(cookie)).map((d) => [d.label, d.this])).toEqual([['Mac', false], ['Phone', true]]);
    expect(await p.add(p.token, p.key, phone)).toEqual(NO); // the same one twice
  });
  test('adding asks for the fingerprint again, and for nothing else', async () => {
    const p = await inside();
    const phone = new Passkey(ORIGIN);
    const signingIn = p.key.use((await p.ask('sign_in')).challenge as string);
    expect(await p.ask('add_make', { answer: signingIn }, p.token)).toEqual(NO);
    expect(await p.add(p.token, phone, phone)).toEqual(NO);
    expect(await p.add('', p.key, phone)).toEqual(NO);
    const { cookie: other = '' } = await p.signIn(p.key);
    const c = (await p.ask('add', {}, p.token)).challenge as string;
    expect(await p.ask('add_make', { answer: p.key.use(c) }, other)).toEqual(NO); // asked for in another session
    for (const w of [{ origin: 'https://evil.example' }, { flags: 0x41 }]) expect(await p.add(p.token, p.key, phone, w)).toEqual(NO);
    const straight = phone.make(c); // without the fingerprint of a device that is in
    expect(await p.ask('add_in', { made: straight, label: 'x' }, p.token)).toEqual(NO);
    expect(await p.list(p.token)).toHaveLength(1);
  });
  test('removing: with a fingerprint for exactly this one, and its sessions end at once', async () => {
    const p = await inside();
    const [phone, tablet] = [new Passkey(ORIGIN), new Passkey(ORIGIN)];
    await p.add(p.token, p.key, phone);
    await p.add(p.token, p.key, tablet);
    const { cookie: lost = '' } = await p.signIn(phone);
    const [, one, two] = (await p.list(p.token)) as unknown as [{ id: string }, { id: string }, { id: string }];
    const ask = async (id: string, token = p.token) => (await p.ask('remove', { device: id }, token)).challenge as string;
    expect(await p.ask('remove_in', { device: one.id, answer: p.key.use(await ask(two.id)) }, p.token)).toEqual(NO);
    expect(await p.ask('remove_in', { device: one.id, answer: p.key.use((await p.ask('sign_in')).challenge as string) }, p.token)).toEqual(NO);
    const waiting = phone.use((await p.ask('sign_in')).challenge as string);
    const halfway = await p.ask('add_make', { answer: phone.use((await p.ask('add', {}, lost)).challenge as string) }, lost);
    expect(await p.ask('remove_in', { device: one.id, answer: p.key.use(await ask(one.id)) }, p.token)).toEqual({ code: 'ok' });
    expect(p.who(lost)).toBeNull();
    expect(Object.keys(p.kept.get('sessions') as object)).toHaveLength(1);
    expect(await p.ask('in', { answer: waiting })).toEqual(NO);
    expect(await p.ask('add_in', { made: new Passkey(ORIGIN).make(halfway.challenge as string), label: 'x' }, lost)).toEqual(NO);
    expect(p.who(p.token)).not.toBeNull();
  });
  test('thrown out while the check runs: nothing is written and nobody gets in', async () => {
    /** Lets the question begin its check, then takes the device away. */
    const meanwhile = async (p: Awaited<ReturnType<typeof inside>>, going: Promise<unknown>, passkey: string) => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      p.store.put('devices', (p.kept.get('devices') as { passkey: string }[]).filter((d) => d.passkey !== passkey));
      return going;
    };
    for (const what of ['in', 'add_make', 'add_in'] as const) {
      const p = await inside();
      const phone = new Passkey(ORIGIN);
      await p.add(p.token, p.key, phone);
      const { cookie = '' } = await p.signIn(phone);
      const answer = phone.use((what === 'in' ? await p.ask('sign_in') : await p.ask('add', {}, cookie)).challenge as string);
      const made = what === 'add_in' ? new Passkey(ORIGIN).make((await p.ask('add_make', { answer }, cookie)).challenge as string) : null;
      expect([what, await meanwhile(p, p.ask(what, made ? { made, label: 'x' } : { answer }, cookie), phone.id)]).toEqual([what, NO]);
      expect(p.kept.get('devices')).toHaveLength(1);
    }
  });
  test('a new passkey counts only in the session that asked for it', async () => {
    const p = await inside();
    const { cookie: other = '' } = await p.signIn(p.key);
    const n = await p.ask('add_make', { answer: p.key.use((await p.ask('add', {}, p.token)).challenge as string) }, p.token);
    const made = new Passkey(ORIGIN).make(n.challenge as string);
    expect(await p.ask('add_in', { made, label: 'x' }, other)).toEqual(NO);
    expect((await p.ask('add_in', { made, label: 'x' }, p.token)).code).toBe('ok');
  });
  test('a session without its device is worth nothing, even if it was left behind', async () => {
    const p = await inside();
    await p.add(p.token, p.key, new Passkey(ORIGIN));
    const [mac] = p.kept.get('devices') as { id: string }[];
    p.store.put('devices', (p.kept.get('devices') as { id: string }[]).filter((d) => d.id !== mac?.id));
    expect(p.who(p.token)).toBeNull();
    expect(await p.ask('devices', {}, p.token)).toEqual(NO);
  });
  test('the last one stays, also when two remove each other at the same moment', async () => {
    const p = await inside();
    const [mac] = (await p.list(p.token)) as unknown as [{ id: string }];
    const remove = async (id: string, by: Passkey, token: string) => { const answer = by.use((await p.ask('remove', { device: id }, token)).challenge as string); return () => p.ask('remove_in', { device: id, answer }, token); };
    expect(await (await remove(mac.id, p.key, p.token))()).toEqual({ code: 'last' });
    const phone = new Passkey(ORIGIN);
    await p.add(p.token, p.key, phone);
    const { cookie: other = '' } = await p.signIn(phone);
    const [, second] = (await p.list(p.token)) as unknown as [object, { id: string }];
    const both = [await remove(second.id, p.key, p.token), await remove(mac.id, phone, other)];
    await Promise.all(both.map((f) => f()));
    expect(p.kept.get('devices')).toHaveLength(1);
  });
  test('names can be changed, by who is in and for what is theirs', async () => {
    const p = await inside();
    const [mac] = (await p.list(p.token)) as unknown as [{ id: string }];
    expect(await p.ask('rename', { name: 'Anna' }, p.token)).toEqual({ code: 'ok' });
    expect(await p.ask('rename', { name: 'Old Mac', device: mac.id }, p.token)).toEqual({ code: 'ok' });
    expect([Object.values(p.names()), (await p.list(p.token))[0]?.label]).toEqual([['Anna'], 'Old Mac']);
    for (const [body, token] of [[{ name: 'Eve' }, ''], [{ name: 'Eve', device: crypto.randomUUID() }, p.token], [{ name: ' ' }, p.token], [{ name: 'a\u202eb' }, p.token]] as [object, string][]) expect(await p.ask('rename', body, token)).toEqual(NO);
    expect(Object.values(p.names())).toEqual(['Anna']);
  });
  test('names of every script, but nothing that can’t be seen', async () => {
    const p = await inside();
    for (const name of ['Zoë', 'می\u200cخواهم', '👩\u200d💻 Maya', 'क्\u200dष']) expect([name, (await p.ask('rename', { name }, p.token)).code, Object.values(p.names())]).toEqual([name, 'ok', [name]]);
    for (const name of ['\u200d\u200c', 'a\nb', 'a\u2066b', 'x'.repeat(61)]) expect([name, await p.ask('rename', { name }, p.token)]).toEqual([name, NO]);
  });
  test('at most twenty', async () => {
    const p = await inside();
    for (let i = 0; i < 19; i++) expect((await p.add(p.token, p.key, new Passkey(ORIGIN))).code).toBe('ok');
    expect(await p.add(p.token, p.key, new Passkey(ORIGIN))).toEqual({ code: 'too_many' });
  });
}); // biome-ignore format: long lines

describe('START_AGAIN', () => {
  test('throws everybody out, whatever they hold, and the wallet lets in the first one again', async () => {
    const p = await inside();
    const waiting = p.key.use((await p.ask('sign_in')).challenge as string);
    const person = p.who(p.token)?.person as string;
    p.again(); // only a new version: nothing happens
    expect(p.who(p.token)).not.toBeNull();
    p.again('2');
    expect([p.who(p.token), await p.ask('in', { answer: waiting }), await p.signIn(p.key)]).toEqual([null, NO, NO]);
    expect(await p.ask('state', {}, p.token)).toMatchObject({ state: 'taken', in: false, first: true, payTo: p.wallet.address });
    const { cookie = '' } = await p.first();
    expect(p.who(cookie)?.person).not.toBe(person); // two with one name share nothing
    expect(Object.values(p.names())).toEqual(['Maya', 'Maya']);
    p.again('1');
    expect(p.who(cookie)).not.toBeNull(); // an update brought the old word back: nobody meant anything by it
    p.again('');
    expect(p.who(cookie)).not.toBeNull(); // nor by a setting that got lost
    p.again('3');
    expect(p.who(cookie)).toBeNull();
    expect(p.kept.get('sessions')).toBeUndefined();
  });
}); // biome-ignore format: long lines
