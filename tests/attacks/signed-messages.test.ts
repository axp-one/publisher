// Forged, changed, old and misdirected messages in AXP's name. Every one has to be refused, each for its own reason.

import { randomUUID } from 'node:crypto';
import { type Expected, type Message, newKey, sign, verify, verifyKeys } from '@axp/core';
import { expect, test } from 'vitest';
import { makeKeys } from '../keys.ts';
import { why } from '../memory.ts';

const keys = await makeKeys();
const siteId = randomUUID();
const t0 = Math.floor(Date.now() / 1000);
const config = (over: Partial<Message<'config'>> = {}): Message<'config'> => ({ v: 1, siteId, version: 5, expiresAt: t0 + 3600, resources: [], ...over }); // biome-ignore format: one message
const says = (jws: string, over: { list?: typeof keys.list; expected?: object; now?: number } = {}) =>
  why(verify('config', jws, over.list ?? keys.list, (over.expected ?? { siteId, minVersion: 5 }) as Expected<'config'>, over.now ?? t0));
const good = await sign('config', config(), keys.site);
const listed = (over: object) => keys.list.map((k) => (k.signs.includes('config') ? { ...k, ...over } : k));

test('a true message is taken', async () => expect(await says(good)).toBe('accepted'));

test('forged or changed: another key under the same name, a name nobody knows, one letter changed, no signature', async () => {
  expect(await says(await sign('config', config(), (await newKey(keys.site.kid)).signing))).toBe('bad signature');
  expect(await says(await sign('config', config(), (await newKey('nobody')).signing))).toBe('unknown key');
  const [head, body, signature] = good.split('.') as [string, string, string];
  const other = Buffer.from(JSON.stringify(config({ version: 6 }))).toString('base64url');
  expect(await says(`${head}.${other}.${signature}`)).toBe('bad signature');
  expect(await says(`${head}.${body}.`)).toBe('bad signature');
  for (const nonsense of ['', '..', 'a.b.c', 'x'.repeat(1000)]) expect(await says(nonsense)).not.toBe('accepted');
  expect(await says('x'.repeat(6_000_001))).toBe('too long');
});

test('one kind of message never passes as another, and a key signs only the kinds it is listed for', async () => {
  const offers = await sign('offers', { v: 1, siteId, version: 5, issuedAt: t0, items: [] }, keys.site);
  expect(await says(offers)).toBe('wrong kind of message');
  expect(await says(await sign('config', config(), keys.gateway))).toBe('this key may not sign config');
});

test('for another site, older than one already seen, or past its end', async () => {
  expect(await says(await sign('config', config({ siteId: randomUUID() }), keys.site))).toBe('meant for someone else');
  expect(await says(await sign('config', config({ version: 4 }), keys.site))).toBe('older than one already seen');
  expect(await says(good, { now: t0 + 3600 })).toBe('out of date');
});

test('whoever asks must say what it expects: left out, the answer is no', async () => {
  expect(await says(good, { expected: { minVersion: 5 } })).toBe('meant for someone else');
  expect(await says(good, { expected: { siteId } })).toBe('older than one already seen');
});

test('a key that was withdrawn, has not begun, or has ended', async () => {
  expect(await says(good, { list: listed({ revoked: true }) })).toBe('key was withdrawn');
  expect(await says(good, { list: listed({ notBefore: t0 + 10 }) })).toBe('key out of date');
  expect(await says(good, { list: listed({ notAfter: t0 }) })).toBe('key out of date');
});

test('the list of keys counts only from the root key, never an older one, and not past its end', async () => {
  const list = { v: 1 as const, version: 3, issuedAt: t0, expiresAt: t0 + 100, keys: keys.list };
  const genuine = await sign('keys', list, keys.root.signing);
  const reads = (jws: string, minVersion = 3, now = t0) => why(verifyKeys(jws, keys.root.x, minVersion, now));
  expect(await reads(genuine)).toBe('accepted');
  expect(await reads(await sign('keys', list, (await newKey('root-key')).signing))).toBe('bad signature');
  expect(await reads(genuine, 4)).toBe('older than one already seen');
  expect(await reads(genuine, 3, t0 + 100)).toBe('out of date');
});
