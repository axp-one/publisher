// The rules of one paid open alone, with a clock of the test's own.

import { randomUUID } from 'node:crypto';
import { type Message, NETWORK, paymentPayload, sha256, sign, TEST_USDC, toHeader } from '@axp/core';
import { PaidOpen } from '@axp/paywall/open';
import { type Address, base58, readPayment } from '@axp/solana';
import * as K from '@solana/kit';
import { expect, test } from 'vitest';
import { address } from './fixtures.ts';
import { makeKeys } from './keys.ts';
import { memory } from './memory.ts';
import { signedPayment } from './sponsor.ts';

const HOUR = 3_600_000;

test('the data comes again for one hour after the payment, whichever way somebody asks, and never after it', async () => {
  const keys = await makeKeys();
  const [siteId, openId, payTo] = [randomUUID(), randomUUID(), address()];
  const ids = { resourceId: randomUUID(), offerId: 'abc123', openId };
  const [service, sponsor] = await Promise.all([K.generateKeyPair(), K.generateKeyPair()]);
  const [feePayer, payKey] = (await Promise.all([service, sponsor].map((k) => K.getAddressFromPublicKey(k.publicKey)))) as [Address, Address];
  const body = new TextEncoder().encode('locked');
  const memo = 'a'.repeat(32);
  const quote = { scheme: 'exact', network: NETWORK, amount: '100', asset: TEST_USDC, payTo, maxTimeoutSeconds: 60, extra: { feePayer, memo } } as const;
  const clock = { ms: Date.now() };
  let sent = 0;
  const open = new PaidOpen(memory(), siteId, {
    now: () => clock.ms,
    alarm: () => {},
    keys: async () => keys.list,
    quote: async () => ({ quote, contentHash: await sha256(body) }),
    noted: async () => undefined,
    receipt: async () => 'receipt',
    gave: async () => 'gave',
    verify: async () => true,
    settle: async () => {
      sent++;
      return { is: 'paid', tx: base58(new Uint8Array(64)) };
    },
    kind: async () => 'text/plain',
    load: async () => ({ body, type: 'text/plain' }),
    landed: async () => false,
    confirmed: async () => false,
  });
  const url = 'https://data.example.com/x';
  const say = async (act: object, more: Record<string, string> = {}) => {
    const at = Math.floor(clock.ms / 1000);
    const ask = await sign('ask', { v: 1, siteId, ...ids, iat: at, exp: at + 60, ...act } as Message<'ask'>, keys.gateway);
    const r = await open.handle(url, ids, new Headers({ 'x-axp-ask': ask, ...more }));
    return [r.status, r.status === 200 ? await r.text() : ((await r.json()) as { state: string }).state];
  };
  expect(await say({ act: 'quote' })).toEqual([402, 'quoted']);
  const wire = await signedPayment(
    { multisig: address() as Address, spendingLimit: address() as Address, payKey, payTo: payTo as Address, mint: TEST_USDC as Address, amount: 100n, memo, feePayer, blockhash: address(), units: 90_000 },
    sponsor.privateKey,
  );
  const { hash } = await readPayment(wire);
  const accessHash = await sha256('token');
  const ways = {
    payment: () => say({ act: 'pay', paymentHash: hash, accessHash }, { 'payment-signature': toHeader(paymentPayload(url, quote, wire)) }),
    token: () => say({ act: 'fetch', accessHash }, { 'x-axp-access': 'token' }),
  };
  expect(await ways.payment()).toEqual([200, 'locked']);
  clock.ms += HOUR - 1;
  for (const way of [ways.payment, ways.token]) expect(await way()).toEqual([200, 'locked']);
  clock.ms += 1;
  for (const way of [ways.payment, ways.token]) expect(await way()).toEqual([410, 'over']);
  expect(sent).toBe(1);
}); // biome-ignore format: long lines
