import { type KeyList, newKey, type SigningKey, sign } from '@axp/core';

export interface Keys {
  root: Awaited<ReturnType<typeof newKey>>;
  gateway: SigningKey;
  jobs: SigningKey;
  site: SigningKey;
  list: KeyList;
  jws: string;
}
export async function makeKeys(): Promise<Keys> {
  const [root, gateway, jobs, site] = (await Promise.all(['root-key', 'gateway-1', 'jobs-1', 'site-1'].map(newKey))) as [
    Keys['root'],
    Keys['root'],
    Keys['root'],
    Keys['root'],
  ];
  const now = Math.floor(Date.now() / 1000);
  const dates = { notBefore: now - 100, notAfter: now + 90_000, revoked: false };
  const list: KeyList = [
    { kid: 'gateway-1', signs: ['ask'], x: gateway.x, ...dates },
    { kid: 'jobs-1', signs: ['final'], x: jobs.x, ...dates },
    { kid: 'site-1', signs: ['config', 'offers'], x: site.x, ...dates },
  ];
  const jws = await sign('keys', { v: 1, version: 1, issuedAt: now, expiresAt: now + 86_400, keys: list }, root.signing);
  return { root, gateway: gateway.signing, jobs: jobs.signing, site: site.signing, list, jws };
}
