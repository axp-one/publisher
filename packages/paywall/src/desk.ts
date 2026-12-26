import { DurableObject } from 'cloudflare:workers';
import type { FrontPages } from '@axp/core';
import { type Data, readLive } from './live.ts';
import { FRONT, PAGES } from './own.ts';
import { type Said, Workbench } from './workbench.ts';

/**
 * Null where a key must not be used. Only where this program is the whole server; and only with a setting of Cloudflare's, without which a Worker
 * that asks an address of its own domain goes past that domain's paywall and protection, straight to the server behind it.
 */
const ownNames = (env: Env) =>
  env.OWN_ADDRESS && Cloudflare.compatibilityFlags.global_fetch_strictly_public
    ? [env.OWN_ADDRESS, env.DATA_PAGE_ADDRESS].filter(Boolean)
    : null;

/** The data page's own object, one for the site. Its rules stand in workbench.ts; here is only how it reaches Cloudflare's storage and `Site`. */
export class Desk extends DurableObject<Env> {
  readonly #site = this.env.SITE.get(this.env.SITE.idFromName('one'));
  readonly #bench = new Workbench(this.ctx.storage.kv, {
    now: Date.now,
    id: () => crypto.randomUUID(),
    alarm: (at) => void this.ctx.storage.setAlarm(at),
    settings: `${this.env.PAY_TO} ${this.env.LOWEST_PRICE}`,
    putFile: (hash, body, type) => this.env.DATA.put(hash, body, { metadata: { type } }),
    deleteFile: (hash) => this.env.DATA.delete(hash),
    putFront: (pages) => this.env.DATA.put(FRONT, JSON.stringify(pages)),
    oldFront: async () => JSON.parse((await this.env.DATA.get(FRONT)) || '{}') as FrontPages,
    oldList: async () => (JSON.parse((await this.env.DATA.get(PAGES)) || '{}') as { pages?: Record<string, string> }).pages ?? {},
    oldFile: async (hash) => {
      const { value, metadata } = await this.env.DATA.getWithMetadata<{ type?: string }>(hash, 'stream');
      if (!value) return null;
      let size = 0; // counted as it goes by, not kept
      for await (const part of value) size += part.length;
      return { size, type: metadata?.type ?? 'text/plain' };
    },
    deleteOldList: () => this.env.DATA.delete(PAGES),
    sell: (rev, pages, live) => this.#site.sell(rev, pages, live),
    look: readLive,
    own: ownNames(this.env),
    company: this.env.COMPANY ? { name: this.env.COMPANY, url: this.env.WEBSITE } : undefined,
    tellAxp: () => this.#site.tellAxp(),
    pagesAtAxp: () => this.#site.pagesAtAxp(),
    log: (what) => console.error(JSON.stringify({ at: 'paywall', what })),
  });
  /** The settings of this program for a data page that stands in a Worker of its own (data.ts), so that nobody has to keep them twice. */
  settings() {
    const { SITE_ID, PAY_TO, LOWEST_PRICE, OWN_ADDRESS, DATA_PAGE_ADDRESS, DATA_PAGE_LOGIN } = this.env as Record<keyof Env, unknown>;
    const all = {
      siteId: SITE_ID,
      payTo: PAY_TO,
      lowestPrice: LOWEST_PRICE,
      address: OWN_ADDRESS,
      page: DATA_PAGE_ADDRESS,
      login: DATA_PAGE_LOGIN,
    };
    return Object.fromEntries(Object.entries(all).map(([k, v]) => [k, String(v ?? '')])) as Record<keyof typeof all, string>;
  }
  /** The first device is in at the data page's own door, so AXP may come for the wallet's signature. */
  entered(): Promise<void> {
    return this.#site.entered();
  }
  ask(who: string, what: string, body: string): Promise<string> {
    return this.#bench.ask(who, what, body).then(JSON.stringify as (s: Said) => string);
  }
  upload(who: string, about: unknown, body: Uint8Array): Promise<string> {
    return this.#bench.upload(who, about, body).then(JSON.stringify as (s: Said) => string);
  }
  /** The data of this moment for one open, never the key. Nothing in this object gives that out: another Worker of the account could ask, too. */
  fresh(page: string, entry: string): Promise<Data | null> {
    return this.#bench.fresh(page, entry);
  }
  override alarm(): Promise<void> {
    return this.#bench.wake();
  }
}

/** Empty, and nothing uses it. Each publisher's settings name it from the first version on, for counts that may come later, and Cloudflare refuses a program without it. */
export class Book extends DurableObject<Env> {}
