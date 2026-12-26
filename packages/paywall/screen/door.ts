// Signing in with a passkey, in the browser. The door in the Worker decides everything; here is only what a person sees.
import { fill, h } from './h.ts';

type Said = { code: string; [more: string]: unknown };
type Button = (text: string, click: () => unknown, kind?: string) => HTMLButtonElement;
type Field = (label: string, input: HTMLInputElement, help?: string) => Node[];
/** Why something stopped, in words for the person. */
class Stop extends Error {}
/** The browser gave no passkey: closed, too late, or it wanted a press first. */
class Closed extends Stop {}

async function ask(what: string, body: object = {}, no = 'The door said no. This page may have been open too long. Load it again and try once more.'): Promise<Said> {
  let r: Response;
  try {
    r = await fetch(`/door/${what}`, { method: 'POST', body: JSON.stringify(body), headers: { 'x-axp-desk': '1' }, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Stop('No connection. Try again.');
  }
  if (!r.ok) throw new Stop(r.status === 429 ? 'The free requests of this day are used up. Come back after midnight UTC.' : 'This did not work. Try again.');
  const said = (await r.json()) as Said;
  if (said.code === 'no') throw new Stop(no);
  if (said.code === 'too_many') throw new Stop('There are 20 devices already. Remove one first.');
  if (said.code === 'last') throw new Stop('This is your last device, so it stays. Add another one first.');
  return said;
} // biome-ignore format: long lines

// --- bytes as text
const to64 = (b: ArrayBuffer | Uint8Array) => btoa(Array.from(new Uint8Array(b as ArrayBuffer), (x) => String.fromCharCode(x)).join(''));
const toUrl = (b: ArrayBuffer) => to64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

// --- passkeys
/** Browsers say "NotAllowedError" for everything: closed, too late, no such passkey. */
const passkey = async (work: Promise<Credential | null>): Promise<PublicKeyCredential> => {
  try {
    const c = await work;
    if (c) return c as PublicKeyCredential;
  } catch (error) {
    if ((error as Error).name === 'InvalidStateError') throw new Stop('This device is let in here already.');
  }
  throw new Closed('Your browser sent nothing back. Nothing has changed. Try again.');
};
async function make(o: Said, name: string) {
  const c = await passkey(
    navigator.credentials.create({
      publicKey: {
        challenge: bytes(o.challenge as string),
        rp: { id: location.hostname, name: 'Data page' },
        user: { id: bytes(o.user as string), name, displayName: name },
        pubKeyCredParams: (o.kinds as number[]).map((alg) => ({ type: 'public-key', alg })),
        excludeCredentials: (o.not as string[]).map((id) => ({ type: 'public-key', id: bytes(id) })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        attestation: 'none',
      },
    }),
  );
  const r = c.response as AuthenticatorAttestationResponse;
  return { id: c.id, rawId: toUrl(c.rawId), type: c.type, response: { clientDataJSON: toUrl(r.clientDataJSON), attestationObject: toUrl(r.attestationObject) } };
} // biome-ignore format: long lines
async function use(challenge: unknown, only: string[] = []) {
  const c = await passkey(
    navigator.credentials.get({
      publicKey: { challenge: bytes(challenge as string), rpId: location.hostname, userVerification: 'required', allowCredentials: only.map((id) => ({ type: 'public-key', id: bytes(id) })) },
    }),
  );
  const r = c.response as AuthenticatorAssertionResponse;
  const response = { clientDataJSON: toUrl(r.clientDataJSON), authenticatorData: toUrl(r.authenticatorData), signature: toUrl(r.signature) };
  return { id: c.id, rawId: toUrl(c.rawId), type: c.type, response: { ...response, ...(r.userHandle ? { userHandle: toUrl(r.userHandle) } : {}) } };
} // biome-ignore format: long lines

// --- wallets. They make themselves known to a page that asks ("Wallet Standard").
interface Account {
  address: string;
}
interface Wallet {
  name: string;
  accounts: readonly Account[];
  features: {
    'standard:connect'?: { connect(): Promise<{ accounts: readonly Account[] }> };
    /** Connects and signs the text of a "Sign-In with Solana" in one window. */
    'solana:signIn'?: { signIn(o: Record<string, string>): Promise<readonly { account: Account; signedMessage: Uint8Array; signature: Uint8Array }[]> };
    'solana:signMessage'?: { signMessage(o: { account: Account; message: Uint8Array }): Promise<readonly { signedMessage: Uint8Array; signature: Uint8Array }[]> };
  };
} // biome-ignore format: long lines
/** The door's text as the fields that a wallet writes it from. */
function fieldsOf(t: string): Record<string, string> {
  const lines = t.split('\n');
  const field = (name: string) => lines.find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2) ?? '';
  return {
    domain: (lines[0] ?? '').split(' ')[0] ?? '', address: lines[1] ?? '', statement: lines[3] ?? '', uri: field('URI'), version: field('Version'), chainId: field('Chain ID'),
    nonce: field('Nonce'), issuedAt: field('Issued At'), expirationTime: field('Expiration Time'), requestId: field('Request ID'),
  };
} // biome-ignore format: one list
/** The wallet's signature of exactly this text. In one window where the wallet can, otherwise connect first and then sign. */
async function signedBy(w: Wallet, payTo: string, wanted: string): Promise<Uint8Array> {
  const [one, connect, sign] = [w.features['solana:signIn'], w.features['standard:connect'], w.features['solana:signMessage']];
  const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
  const right = (a: Account | undefined) => {
    if (a?.address === payTo) return a;
    if (!a) throw new Stop('The wallet did not connect. Try again.');
    throw new Stop(`This program pays ${short(payTo)}, and ${w.name} has ${short(a.address)} open. Is ${short(payTo)} yours? Then switch to it in ${w.name} and press the button again. If you don’t know it, write nothing here. Go back to AXP and install a new one.`);
  };
  if (one) {
    const [got] = await one.signIn(fieldsOf(wanted)).catch(() => {
      throw new Stop('The wallet did not sign. Nothing has changed. Try again.');
    });
    right(got?.account);
    if (got && new TextDecoder().decode(got.signedMessage) === wanted) return got.signature;
  } // a wallet that writes the text in its own way signs ours as a plain message
  const { accounts } = await (connect as NonNullable<typeof connect>).connect().catch(() => {
    throw new Stop('The wallet did not connect. Try again.');
  });
  const account = right(accounts.find((a) => a.address === payTo) ?? accounts[0]);
  const [got] = await (sign as NonNullable<typeof sign>).signMessage({ account, message: new TextEncoder().encode(wanted) }).catch(() => {
    throw new Stop('The wallet did not sign. Nothing has changed. Try again.');
  });
  if (!got) throw new Stop('The wallet did not sign. Nothing has changed. Try again.');
  return got.signature;
} // biome-ignore format: long lines
const wallets = new Set<Wallet>();
let onWallet = () => {};
function lookForWallets() {
  const api = {
    register: (...some: Wallet[]) => {
      for (const w of some) if (w.features['solana:signMessage'] && w.features['standard:connect']) wallets.add(w);
      onWallet();
      return () => {};
    },
  };
  addEventListener('wallet-standard:register-wallet', (e) => (e as CustomEvent<(a: typeof api) => void>).detail(api));
  dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }));
}

const computer = () => {
  const system = /iPhone|iPad|Android|Macintosh|Windows|Linux/.exec(navigator.userAgent)?.[0] ?? '';
  return (
    { Macintosh: 'Mac', Windows: 'Windows computer', Linux: 'Linux computer', Android: 'Android phone' }[system] ??
    (system || 'This device')
  );
};
const text = (value = '') => h('input', { type: 'text', autocomplete: 'off', maxlength: '60', is: { value } });
const typed = (i: HTMLInputElement, what: string) => {
  if (!i.value.trim()) throw new Stop(`Write ${what} first.`);
  // The door's own rule for names.
  if (!/^(?=.*[^\p{C}\s])(?:[^\p{C}]|\u200c|\u200d)+$/u.test(i.value.trim()))
    throw new Stop('There is a character in it that can’t be shown. Write it again by hand.');
  return i.value.trim();
};

/** Everything before somebody is in. Comes back when they are. */
export async function signIn(place: Element, button: Button): Promise<void> {
  lookForWallets();
  const wrong = h('div', { role: 'alert' });
  /** What a press does. What went wrong stands under it. */
  const doing = (work: () => Promise<unknown>) => async () => {
    fill(wrong);
    try {
      await work();
    } catch (error) {
      fill(wrong, h('div', { class: 'box bad' }, error instanceof Stop ? error.message : 'This did not work. Try again.'));
    }
  };
  const screen = (title: string, ...what: Parameters<typeof fill> extends [Element, ...infer C] ? C : never) => {
    onWallet = () => {};
    fill(wrong);
    fill(place, h('div', { class: 'door' }, h('h1', {}, title), ...what, wrong));
  };
  return new Promise((inside) => {
    const waiting = (knownBy: unknown) => {
      // Near the end of the hour the program can't see it at once.
      if (typeof knownBy === 'number' && knownBy < Date.now() - 60_000)
        screen('Waiting for Cloudflare', h('p', {}, 'Cloudflare hasn’t said yet that AXP’s key to this account is dead. This page opens once it has. It looks again every few seconds.'));
      else if (typeof knownBy === 'number') {
        const at = new Date(knownBy).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        screen('Waiting for Cloudflare', h('p', {}, `Have you confirmed at Cloudflare already? Then this page opens by ${at}. You can close it and come back.`), h('p', {}, 'If you haven’t, the time for it is over. Install again from AXP.'));
      } else screen('Waiting for Cloudflare', h('p', {}, 'This page opens when the Cloudflare account is yours. Confirm at Cloudflare, then come back here. It looks again every few seconds.'));
      setTimeout(() => void begin(), 6_000);
    };
    const again = () => {
      screen('Sign in', h('p', {}, 'With this device: your fingerprint, your face or your PIN.'),
        h('p', {}, button('Sign in', doing(async () => {
          await ask('in', { answer: await use((await ask('sign_in')).challenge) }, 'The door said no. This device may have been removed here, or the page was open too long. Load it again, or use another device.');
          inside();
        }), 'btn go')),
        h('p', {}, button('I have lost every device', lost, 'link')));
    };
    const lost = () => {
      screen('Begin again with your wallet',
          h('p', {}, 'Sign in at Cloudflare. Open Workers & Pages, the program whose name ends in “-data”, Settings, Variables and Secrets. Change START_AGAIN to a word that never stood there, such as the date of today, and deploy.'),
          h('p', {}, 'Then come back here at once and let this device in with the wallet that gets the money. Your pages, data and sales stay.'), h('p', {}, button('Back', begin)));
    };
    // Two presses. The passkey comes first, because browsers ask for one only soon after a press; a wallet has no such rule.
    const first = (payTo: string) => {
      screen('Let this device in',
        h('p', {}, 'Your fingerprint, your face or your PIN opens this page from now on. Then your wallet signs once, to show that you are the one who gets the money.'),
        h('p', {}, button('Use fingerprint or screen lock', doing(async () => {
          const made = await make(await ask('first'), 'Data page');
          withWallet(payTo, made, await ask('first_text', { made }));
        }), 'btn go')),
        h('p', { class: 'soft' }, 'Browsers call that a passkey.'));
    };
    const withWallet = (payTo: string, made: Awaited<ReturnType<typeof make>>, o: Said) => {
      const list = h('div', { class: 'row' });
      const go = (w: Wallet) => doing(async () => {
        const signature = to64(await signedBy(w, payTo, o.text as string));
        const enter = async () => {
          await ask('first_in', { ticket: o.ticket, signature, answer: await use(o.challenge, [made.id]), label: computer() });
          inside();
        };
        try {
          await enter();
        } catch (error) {
          if (!(error instanceof Closed)) throw error;
          // Some browsers want a press of its own here.
          screen('Last step', h('p', {}, 'Use your fingerprint or screen lock once more.'), h('p', {}, button('Go on', doing(enter), 'btn go')));
        }
      });
      screen('Now your wallet', h('p', {}, 'This program pays to ', h('b', { class: 'long' }, payTo), '. Sign with that wallet. This moves no money.'), list);
      onWallet = () => fill(list, ...(wallets.size ? [...wallets].map((w) => button(`Sign with ${w.name}`, go(w), 'btn go')) : [h('p', {}, 'No Solana wallet was found in this browser. Open this page where your wallet is, or add the wallet and load the page again.')]));
      onWallet();
    };
    const begin = async () => {
      if (!window.PublicKeyCredential) return screen('This browser is too old', h('p', {}, 'It can’t use your fingerprint or screen lock for a page. Open this page in a newer one.'));
      try {
        const s = await ask('state');
        if (s.in) inside();
        else if (s.code === 'not_ready') screen('Not ready', h('p', {}, 'The two parts of this program don’t fit together. Install again from AXP.'));
        else if (s.state !== 'taken') waiting(s.knownBy);
        else if (s.first) first(s.payTo as string);
        else again();
      } catch (error) {
        screen('This page did not load', h('p', {}, (error as Error).message), h('p', {}, button('Try again', begin)));
      }
    };
    void begin();
  });
} // biome-ignore format: long lines

export const signOut = () => ask('out');

/** The devices of this person, for the settings. */
export async function devices(button: Button, field: Field, twice: (key: string, text: string, more: string, work: () => unknown, kind?: string) => Node, day: (at: number) => string, me: string): Promise<Node> {
  const place = h('section', { class: 'card' });
  const wrong = h('div', { role: 'alert' });
  const doing = (work: () => Promise<unknown>) => async () => {
    try {
      await work();
    } catch (error) {
      fill(wrong, h('div', { class: 'box bad' }, error instanceof Stop ? error.message : 'This did not work. Try again.'));
    }
  };
  const change = h('div');
  /** One field for a new name, where it was asked for. */
  const rename = (old: string, send: (name: string) => Promise<unknown>) => {
    const i = text(old);
    fill(change, ...field('New name', i), h('p', {}, button('Save', doing(async () => { await send(typed(i, 'a name')); await draw(); }))));
    i.focus();
  };
  const draw = async () => {
    fill(change);
    const { devices: list } = (await ask('devices')) as unknown as { devices: { id: string; label: string; at: number; this: boolean }[] };
    const label = text();
    const adding = h('div');
    fill(wrong);
    fill(place, h('h2', {}, 'You and your devices'),
      h('dl', {}, h('dt', {}, 'Your name'), h('dd', {}, `${me} `, button('Change', () => rename(me, async (name) => { await ask('rename', { name }); location.reload(); }), 'link')), ...list.flatMap((d) => [h('dt', {}, d.label), h('dd', {}, `Added on ${day(d.at)}${d.this ? ', this one' : ''} `, button('Rename', () => rename(d.label, (name) => ask('rename', { name, device: d.id })), 'link'), ' ', list.length > 1 && twice(`device/${d.id}`, 'Remove', d.this ? 'You are signed out here at once.' : 'It is signed out at once and can’t come in any more. Look whether you know every device that is left.', doing(async () => {
        const o = await ask('remove', { device: d.id });
        await ask('remove_in', { device: d.id, answer: await use(o.challenge, o.with as string[]) });
        if (d.this) location.reload();
        else await draw();
      }), 'link'))])),
      change,
      list.length === 1 && h('p', { class: 'soft' }, 'Add a second one, so that a lost device does no harm.'),
      h('p', { class: 'soft' }, 'Bookmark this page and always come here by the bookmark. AXP never asks for your data on another page.'),
      ...field('Name of another device', label, 'your phone, or a security key'),
      h('p', {}, button('Add it', doing(async () => {
        const name = typed(label, 'a name for the device');
        const o = await ask('add');
        const next = await ask('add_make', { answer: await use(o.challenge, o.with as string[]) });
        fill(adding, h('p', {}, `Now let ${name} in. Your browser asks which device you mean. `, button('Let it in', doing(async () => {
          await ask('add_in', { made: await make(next, name), label: name });
          await draw();
        }), 'btn go')));
      }))), adding, wrong);
  };
  await draw();
  return place;
} // biome-ignore format: long lines
