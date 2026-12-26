/**
 * What the wallet signs at the door of a program that AXP installed, in the form that wallets know ("Sign-In with Solana"). They refuse or warn when the
 * address isn't that of the page. The program checks it to let the first device in, and AXP to know whose wallet it is. `request`: which device.
 */
export const DOOR_LASTS = 10 * 60_000;
export const doorProof = (o: { origin: string; payTo: string; nonce: string; at: number; request: string }) =>
  [
    `${new URL(o.origin).host} wants you to sign in with your Solana account:`,
    o.payTo,
    '',
    'Let this device into the data page of my AXP program, and show AXP that this wallet is mine. This moves no money.',
    '',
    `URI: ${o.origin}`,
    'Version: 1',
    'Chain ID: devnet',
    `Nonce: ${o.nonce}`,
    `Issued At: ${new Date(o.at).toISOString()}`,
    `Expiration Time: ${new Date(o.at + DOOR_LASTS).toISOString()}`,
    `Request ID: ${o.request}`,
  ].join('\n');

/** AXP asks an installed program for its owner's signature with the hash of this. The key itself is dead by then, and never goes anywhere but Cloudflare. */
export const installWord = (key: string) => `AXP asks for the owner's signature ${key}`;
