import type { Message } from './messages.ts';
import { BadMessage, type KeyList, newKey, readSigningKey, type SigningKey, verifyKeys } from './signing.ts';

/** The part of a Durable Object's storage our rules need. Writes made together are kept together, and before anything goes out. */
export interface Store {
  get<T>(key: string): T | undefined;
  put<T>(key: string, value: T): void;
  delete(key: string): unknown;
}

/** Takes in a newer list of AXP's public keys, if the root key signed it. Anyone may bring it. */
export async function acceptKeys(store: Store, jws: string, rootKey: string, now: number): Promise<void> {
  const newest = () => keptKeys(store, rootKey)?.version ?? 1;
  const list = await verifyKeys(jws, rootKey, newest(), now);
  // Looked up again: another list may have come in while we checked this one.
  if (list.version < newest()) return;
  store.put('keys', list);
  store.put('keys/root', rootKey);
}
/**
 * The last list, if the root key that stands in the settings now has signed it. So another AXP_ROOT_KEY shuts out whoever stole the old one: what
 * the old one vouched for counts for nothing from that moment on.
 */
export const keptKeys = (store: Store, rootKey: string): Message<'keys'> | undefined =>
  store.get('keys/root') === rootKey ? store.get<Message<'keys'>>('keys') : undefined;
/** The keys to check a message with. A list past its date counts for nothing: a withdrawn key must not live on where news is slow. */
export function keysNow(store: Store, rootKey: string, now: number): KeyList {
  const list = keptKeys(store, rootKey);
  if (!list || now >= list.expiresAt) throw new BadMessage('no list of keys in date');
  return list.keys;
}

/**
 * A key a Worker makes for itself on first use, so no person ever handles it. Cloudflare can only keep it as text, so whoever can deploy
 * code to that Worker could read it.
 */
export async function ownKey(store: Store, name: string): Promise<{ signing: SigningKey; x: string }> {
  if (!store.get(`own/${name}`)) {
    const { x, privateJwk } = await newKey(name);
    if (!store.get(`own/${name}`)) store.put(`own/${name}`, { x, privateJwk }); // two first requests at once: the first one stored counts
  }
  const { x, privateJwk } = store.get(`own/${name}`) as { x: string; privateJwk: string };
  return { signing: await readSigningKey(privateJwk), x };
}
