// The data page as a Worker of its own, in a program that AXP installed. Readers never come here. It has the page,
// the door, and a connection to `Desk` in the readers' Worker, which keeps everything else and knows the settings.
import { DurableObject } from 'cloudflare:workers';
import { createHash } from 'node:crypto';
import { installWord, solanaAddress, VERSION } from '@axp/core';
import type { Address } from '@axp/solana';
import { answer, asked, failed, file, fromOurPage, LOCAL, nothing, PASSKEYS } from './data-page.ts';
import type { Desk } from './desk.ts';
import { Doorman, type Person, SESSION } from './door.ts';

/** What wrangler.data.jsonc gives. By hand, because two generated lists in one package get in each other's way. */
interface Settings {
  DATA_PAGE_ADDRESS: string;
  PERSON: string;
  START_AGAIN: string;
  INSTALL_ENDS: string;
  CLOUDFLARE_API: string;
  DOOR: DurableObjectNamespace<Door>;
  DESK: DurableObjectNamespace<Desk>;
  /** Secrets: the key that AXP installed this with, and the account it is for. After the takeover the key is dead. */
  INSTALL_KEY?: string;
  INSTALL_ACCOUNT?: string;
}
const desk = (env: Settings) => env.DESK.get(env.DESK.idFromName('one'));
const originOf = (host: string) => `http${LOCAL.test(host) ? '' : 's'}://${host}`;

export class Door extends DurableObject<Settings> {
  readonly #man = new Doorman(this.ctx.storage.kv, {
    now: Date.now,
    origin: originOf(this.env.DATA_PAGE_ADDRESS),
    person:
      String(this.env.PERSON ?? '')
        .trim()
        .slice(0, 60) || 'Owner',
    word: String(this.env.START_AGAIN ?? '').trim(),
    ends: this.#ends(),
    askCloudflare: () => this.#askCloudflare(),
    axp: this.env.INSTALL_KEY ? createHash('sha256').update(installWord(this.env.INSTALL_KEY)).digest('base64url') : '',
    entered: () => desk(this.env).entered(),
    payTo: async () => {
      const s = await desk(this.env).settings();
      const wallet = solanaAddress.safeParse(s.payTo);
      // One kind of login at a time, and both parts have to mean the same page.
      return s.login === PASSKEYS && s.page === this.env.DATA_PAGE_ADDRESS && s.address && s.address !== s.page && wallet.success
        ? (wallet.data as Address)
        : null;
    },
  });
  #ends(): [number, number] {
    const [a = '', b = ''] = String(this.env.INSTALL_ENDS).split(' ');
    return [Date.parse(a), Date.parse(b)];
  }
  /** A harmless question: which programs are there? Its answer is not read. */
  async #askCloudflare(): Promise<number> {
    const { INSTALL_KEY: key, INSTALL_ACCOUNT: account, CLOUDFLARE_API: api } = this.env;
    if (!key || !account) return 0;
    try {
      const r = await fetch(`${api}/accounts/${account}/workers/scripts`, {
        headers: { authorization: `Bearer ${key}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(5_000),
      });
      await r.body?.cancel();
      return r.status;
    } catch {
      return 0;
    }
  }
  async ask(what: string, body: string, token: string): Promise<{ said: string; cookie?: string }> {
    const a = await this.#man.ask(what, body, token);
    return { ...a, said: JSON.stringify(a.said) };
  }
  /** Who is this, and the names for the history. */
  async who(token: string): Promise<(Person & { names: Record<string, string> }) | null> {
    const p = await this.#man.inside(token);
    return p && { ...p, names: this.#man.names() };
  }
}

const COOKIE = '__Host-axp';
const tokenOf = (request: Request) =>
  new RegExp(`(?:^|; )${COOKIE}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
const cookie = (token: string) => `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${token ? SESSION / 1000 : 0}`;

export default {
  async fetch(request, env): Promise<Response> {
    try {
      const url = new URL(request.url);
      const { pathname } = url;
      // Only the one address that was written in. A passkey belongs to it, and a preview version has another.
      if (!env.DATA_PAGE_ADDRESS || url.origin !== originOf(env.DATA_PAGE_ADDRESS)) return nothing();
      // The page is the same for everybody. A cookie does not come along when somebody follows a link from elsewhere, so it asks by itself who is in.
      if (request.method === 'GET')
        return pathname === '/.axp/version'
          ? answer(JSON.stringify({ code: 'ok', version: VERSION }))
          : (file(pathname, PASSKEYS) ?? nothing());
      if (!fromOurPage(request, url)) return nothing();
      const door = env.DOOR.get(env.DOOR.idFromName('one'));
      if (pathname.startsWith('/door/')) {
        if (!(Number(request.headers.get('content-length') ?? Number.NaN) <= 40_000)) return nothing();
        const a = await door.ask(pathname.slice('/door/'.length), await request.text(), tokenOf(request));
        const r = answer(a.said);
        if (a.cookie !== undefined) r.headers.set('set-cookie', cookie(a.cookie));
        return r;
      }
      const me = pathname.startsWith('/api/') && (await door.who(tokenOf(request)));
      if (!me) return nothing();
      const { page: _, login: __, ...settings } = pathname === '/api/settings' ? await desk(env).settings() : { page: '', login: '' };
      return await asked(request, url, me.person, desk(env), () => ({ people: [], names: me.names, ...settings }));
    } catch {
      return failed();
    }
  },
} satisfies ExportedHandler<Settings>;
