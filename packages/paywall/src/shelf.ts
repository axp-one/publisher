import {
  acceptKeys, BadMessage, type KeyList, keptKeys, keysNow, type Message, NETWORK, OPENS_FOR, paymentMemo, readLink, type SigningKey, type Store, sha256, sign, signerOf, TEST_USDC, verify, type X402Quote,
} from '@axp/core'; // biome-ignore format: one list

export interface ShelfSetup {
  siteId: string;
  rootKey: string;
  /** Set by the publisher in their own Worker. AXP can never send them. */
  payTo: string;
  lowestPrice: bigint;
  memoSecret: Uint8Array;
  receiptKey: SigningKey;
}
export interface Quoted {
  quote: X402Quote;
  contentHash: string;
}
type Kind = 'config' | 'offers';
type Page = Message<'config'>['resources'][0];
type Offer = Message<'offers'>['items'][0];
interface Head {
  /** Only for a program from before 0.3.3, should the site go back to it. */
  version: number;
  ids: string[];
  /** AXP's public key that signed this. When that key is withdrawn, what it signed counts for nothing any more. */
  by: string;
  expiresAt?: number;
}
export type Shown = Record<
  string,
  Pick<Offer, 'resourceId' | 'offerId' | 'advertiserName' | 'line' | 'landingUrl' | 'linkKey' | 'priceAtomic'> & {
    title: string;
    until: number;
    /** AXP's root key, so that a page view sees when the publisher has changed it (page.ts). */
    root: string;
  }
>;
const OLDER = 'older than one already seen';
/** Set while the pages don't show yet what AXP last sent: Cloudflare's storage refused to take it. */
const UNSHOWN = 'unshown';
const DAY = 86_400;
/** How many payments a day may count as landed on AXP's word alone, for a site without a Solana node of its own. Honest ones are rare. */
export const BELIEVED = 10;
/** So long after AXP last sent its settings the site still sells, at most. AXP sends them anew twice a day, each good for two days. */
const AT_MOST = 3 * DAY;
/**
 * How often a day AXP may have the list for the pages written. Cloudflare allows 1,000 writes a day, and the publisher needs theirs. After that only
 * every ten minutes, never not at all: an offer hides after an hour without news, and false ones have to go when AXP is well again.
 */
export const SHOWS_A_DAY = 300;
const SLOWLY = 600;
const NAMES: Record<Kind, string> = { config: 'page', offers: 'offer' };

/** What the site last heard from AXP, and the site's own secrets. The last good version stays until a newer good one comes. */
export class Shelf {
  readonly #store: Store;
  readonly #me: ShelfSetup;
  readonly #now: () => number;
  constructor(store: Store, me: ShelfSetup, now: () => number) {
    this.#store = store;
    this.#me = me;
    this.#now = () => Math.floor(now() / 1000);
  }
  keys = (): KeyList => keysNow(this.#store, this.#me.rootKey, this.#now());
  acceptKeys = (jws: string) => acceptKeys(this.#store, jws, this.#me.rootKey, this.#now());
  /** What counts of the last message: nothing, once its key was withdrawn or left out of the list. A key that only came to its end takes nothing with it. */
  #head(kind: Kind): Head | undefined {
    const head = this.#store.get<Head>(kind);
    return head && this.#standing(kind).includes(head.by) ? head : undefined;
  }
  /** AXP's public keys that may sign this and weren't withdrawn. */
  #standing = (kind: Kind) =>
    (keptKeys(this.#store, this.#me.rootKey)?.keys ?? []).filter((k) => !k.revoked && k.signs.includes(kind)).map((k) => k.x);
  /**
   * The highest number seen, kept for each key by itself. So a withdrawn key takes its own number with it, and a thief's high one locks out no
   * honest news. The numbers of the good keys stay, and nobody can bring their old messages again.
   */
  #version = (kind: Kind) => Math.max(0, ...this.#standing(kind).map((x) => this.#store.get<number>(`${kind}/by/${x}`) ?? 0));

  /** Anyone may bring these; only AXP's signature and a higher number count. Every page has its own row, so a large site fits. */
  async accept(kind: Kind, jws: string): Promise<void> {
    const keys = this.keys();
    const m = await verify(kind, jws, keys, { siteId: this.#me.siteId, minVersion: 1 }, this.#now());
    const rows: (Page | Offer)[] = 'items' in m ? m.items : m.resources;
    for (const r of rows) if (BigInt(r.priceAtomic) < this.#me.lowestPrice) throw new BadMessage('a price is below what this site accepts');
    // The number follows the clock. One from far ahead, made with a stolen key, would shut out every honest update after it.
    if (m.version > this.#now() + DAY) throw new BadMessage('a version from the future');
    // Looked up only now: another update may have come in while we checked this one.
    if (m.version <= this.#version(kind)) throw new BadMessage(OLDER);
    const ids = rows.map((r) => ('offerId' in r ? r.offerId : r.resourceId));
    for (const old of this.#store.get<Head>(kind)?.ids ?? []) if (!ids.includes(old)) this.#store.delete(`${NAMES[kind]}/${old}`);
    rows.forEach((r, i) => {
      this.#store.put(`${NAMES[kind]}/${ids[i]}`, r);
    });
    const by = signerOf(kind, jws, keys) as string;
    this.#store.put(`${kind}/by/${by}`, m.version);
    this.#store.put<Head>(kind, {
      version: m.version,
      ids,
      by,
      ...('expiresAt' in m ? { expiresAt: Math.min(m.expiresAt, this.#now() + AT_MOST) } : {}),
    });
  }
  /** Asked every time and not only when an offer comes in: the publisher may have raised the price since. */
  #tooCheap = (o: Offer) => BigInt(o.priceAtomic) < this.#me.lowestPrice;
  #row = <T>(kind: Kind, id: string) => this.#store.get<T>(`${NAMES[kind]}/${id}`);

  /** Where AXP believes this page stands. */
  pathOf = (resourceId: string) => (this.#head('config') ? this.#row<Page>('config', resourceId)?.publicPath : undefined);

  /**
   * Takes in what AXP sent, keys first, because the others are checked with them. `write` puts the list for the pages outside: only when AXP
   * really sent something new, because a site may write it once a second and 1,000 times a day, and anyone can call us.
   */
  async update(m: Record<string, unknown>, write: (list: string) => Promise<void>): Promise<boolean> {
    let news = 0;
    let refused: unknown;
    try {
      if (typeof m.keys === 'string') {
        const stood = !!this.#head('config') && !!this.#head('offers');
        await this.acceptKeys(m.keys);
        // The key behind the offers was withdrawn: they leave the pages now, and not only when AXP sends new ones.
        if (stood && !(this.#head('config') && this.#head('offers'))) {
          this.#store.put(UNSHOWN, { news: 0, kind: 'keys', tried: 0 });
          news++;
        }
      }
      for (const kind of ['config', 'offers'] as const) {
        const jws = m[kind];
        if (typeof jws !== 'string') continue;
        await this.accept(kind, jws);
        this.#store.put(UNSHOWN, { news: this.#version(kind), kind, tried: 0 });
        news++;
      }
    } catch (error) {
      refused = error;
    }
    // If the storage refused the last time, that is made up for now: AXP sends the same again, and it is no news any more.
    const due = this.#store.get<{ news: number; kind: string; tried: number }>(UNSHOWN);
    const late = !news && !!due && this.#now() - due.tried > 10;
    if (due && (news || late)) {
      const day = Math.floor(this.#now() / DAY);
      const shows = () => {
        const had = this.#store.get<{ day: number; times: number; at: number }>('shows');
        return had?.day === day ? had : { day, times: 0, at: 0 };
      };
      // What AXP sent counts for every price at once. Only the pages show it later: AXP hears "refused" and sends it again.
      const { times, at } = shows();
      if (times >= SHOWS_A_DAY && this.#now() < at + SLOWLY) throw new Error('AXP changed the pages too often today');
      this.#store.put(UNSHOWN, { ...due, tried: this.#now() });
      await write(JSON.stringify(this.shown()));
      this.#store.put('shows', { day, times: shows().times + 1, at: this.#now() }); // only what was written counts
      const now = this.#store.get<{ news: number; kind: string }>(UNSHOWN);
      if (now?.news === due.news && now.kind === due.kind) this.#store.delete(UNSHOWN); // unless something newer came in while we wrote
    }
    if (refused && !(late && (refused as Error).message === OLDER)) throw refused;
    return news > 0 || late;
  }
  /** What stands on the site's pages now, by path. Read on every page view, so it is kept as one small list outside this object. */
  shown(): Shown {
    const until = this.#head('config')?.expiresAt ?? 0;
    const pages: Shown = {};
    if (!until) return pages;
    for (const id of this.#head('offers')?.ids ?? []) {
      const o = this.#row<Offer>('offers', id) as Offer;
      const page = this.#row<Page>('config', o.resourceId);
      if (!o.showUntil || !page?.sponsored || this.#tooCheap(o)) continue;
      const { resourceId, offerId, advertiserName, line, landingUrl, linkKey, priceAtomic } = o;
      pages[page.publicPath] = {
        resourceId,
        offerId,
        advertiserName,
        line,
        ...(landingUrl && { landingUrl }),
        linkKey,
        priceAtomic,
        title: page.title,
        until: Math.min(o.showUntil, until),
        root: this.#me.rootKey,
      };
    }
    return pages;
  }

  /**
   * The price of one open. Nothing comes from the request. Which data it is for says the publisher's own list, `contentHash`, and not the one
   * in AXP's settings: AXP does not choose what is sold here.
   */
  async quote(
    o: { resourceId: string; offerId: string; openId: string },
    feePayer: string,
    contentHash: string | undefined,
  ): Promise<Quoted | string> {
    const until = this.#head('config')?.expiresAt ?? 0;
    if (this.#now() >= until) return 'settings_expired';
    const page = this.#row<Page>('config', o.resourceId);
    const offer = this.#head('offers') && this.#row<Offer>('offers', o.offerId);
    if (!page?.sponsored || offer?.resourceId !== o.resourceId) return 'unknown_offer';
    if (this.#now() >= offer.honourUntil) return 'offer_ended';
    if (this.#tooCheap(offer)) return 'below_lowest_price';
    if (!contentHash) return 'no_data';
    const { payTo } = this.#me;
    const memo = await paymentMemo(this.#me.memoSecret, { ...o, contentVersion: contentHash, priceAtomic: offer.priceAtomic, payTo });
    return {
      contentHash,
      quote: {
        scheme: 'exact', network: NETWORK, amount: offer.priceAtomic, asset: TEST_USDC, payTo, maxTimeoutSeconds: 60, extra: { feePayer, memo },
      },
    }; // biome-ignore format: one price
  }
  /** Which page this link opens. Undefined when it isn't one of ours, or too old to begin anything. */
  async opens(offerId: string, link: string): Promise<string | undefined> {
    const offer = this.#head('offers') && this.#row<Offer>('offers', offerId);
    if (!offer) return;
    const key = Uint8Array.from(atob(offer.linkKey.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
    const read = await readLink(key, offerId, link, this.#now() * 1000);
    return read && read.age <= OPENS_FOR ? offer.resourceId : undefined;
  }
  /** The payments of this day (UTC) that count as landed on AXP's word alone. */
  #believed(): { day: number; txs: string[] } {
    const day = Math.floor(this.#now() / DAY);
    const had = this.#store.get<{ day: number; txs: string[] }>('believed');
    return had?.day === day ? had : { day, txs: [] };
  }
  usedUp = () => this.#believed().txs.length >= BELIEVED;
  /** Is AXP believed about this payment, without a look at the chain? So a thief inside AXP gets a few pieces of data a day, not all. */
  believe(tx: string): boolean {
    const { day, txs } = this.#believed();
    if (txs.includes(tx)) return true;
    if (txs.length >= BELIEVED) return false;
    this.#store.put('believed', { day, txs: [...txs, tx] });
    return true;
  }
  receipt = (sale: Message<'sale'>) => sign('sale', sale, this.#me.receiptKey);
  /** Our word that an assistant was answered with this data. */
  gave = (o: Pick<Message<'gave'>, 'openId' | 'contentHash' | 'at'>) =>
    sign('gave', { v: 1, siteId: this.#me.siteId, ...o }, this.#me.receiptKey);
  /** The price of one new open, good only with exactly this visit. */
  price = async (o: { openId: string; resourceId: string; offerId: string }, visit: string, quote: X402Quote) =>
    sign(
      'price',
      { v: 1, siteId: this.#me.siteId, openId: o.openId, resourceId: o.resourceId, offerId: o.offerId, visit: await sha256(visit), quote, iat: this.#now(), exp: this.#now() + 60 },
      this.#me.receiptKey,
    ); // biome-ignore format: one message
  /** Tells AXP which data stands on which page now, and what the publisher set here. */
  data = (pages: Record<string, string>) => {
    const { siteId, payTo, lowestPrice, receiptKey } = this.#me;
    const about = { v: 1, siteId, pages, payTo, lowestPriceAtomic: String(lowestPrice) } as const;
    return sign('data', { ...about, iat: this.#now(), exp: this.#now() + 60 }, receiptKey);
  };
  /** Asks AXP which pages this site has there. */
  pages = () => sign('pages', { v: 1, siteId: this.#me.siteId, iat: this.#now(), exp: this.#now() + 60 }, this.#me.receiptKey);
  /** Tells AXP who opened a link here. */
  visit = (o: Pick<Message<'visit'>, 'offerId' | 'link' | 'again' | 'address' | 'agent'>) =>
    sign('visit', { v: 1, siteId: this.#me.siteId, ...o, iat: this.#now(), exp: this.#now() + 60 }, this.#me.receiptKey);
}
