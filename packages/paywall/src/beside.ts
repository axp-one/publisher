import type { Quoted, Shelf } from './shelf.ts';

type Visit = Parameters<Shelf['visit']>[0];
type Ids = { resourceId: string; offerId: string; openId: string };
/** The price of one new open, as it goes beside a visit. */
export interface Beside extends Ids {
  jws: string;
  quoted: Quoted;
}
const MINUTE = 60_000;
/** So many notes at most. A stranger needs a page view for each, and the oldest goes first. */
const NOTES = 1_000;
/** How often a minute a price is worked out again for an open that isn't noted (any more). Anybody can ask, and it needs a look into the storage. */
const AGAIN = 60;

export interface PricesOutside {
  now(): number;
  uuid(): string;
  shelf: Shelf;
  /** Prices the page now. Undefined when it isn't sold, or not in this way: live data needs a look at the publisher's own source. */
  quote(o: Ids): Promise<Quoted | undefined>;
  /** Can this data stand on a page that we write ourselves? */
  fits(contentHash: string): Promise<boolean>;
}
/**
 * Prices that go beside a visit. Nothing here is saved: only a payment from AXP begins an open. The notes answer the
 * signer, which asks this site itself for the price of that open.
 */
export class Prices {
  readonly #notes = new Map<string, { link: string; at: number; ids: Ids; quoted: Quoted }>();
  readonly #links = new Map<string, number>();
  readonly #again = { minute: 0, count: 0 };
  readonly #out: PricesOutside;
  constructor(out: PricesOutside) {
    this.#out = out;
  }
  #tidy<T>(notes: Map<string, T>, at: (x: T) => number) {
    // Both maps are in the order in which things came, so the oldest stands first.
    for (const [key, x] of notes) {
      if (notes.size < NOTES && this.#out.now() < at(x) + MINUTE) break;
      notes.delete(key);
    }
  }
  /** Only for the first visit of a real link by somebody who calls themselves ChatGPT. Everybody else takes the longer way, and costs no more than before. */
  async beside(o: Visit, visit: string): Promise<Beside | undefined> {
    if (o.again || !/\bChatGPT-User\/\d/.test(o.agent)) return;
    const { now, shelf } = this.#out;
    const resourceId = await shelf.opens(o.offerId, o.link);
    this.#tidy(this.#links, (at) => at);
    if (!resourceId || this.#links.has(o.link)) return;
    this.#links.set(o.link, now()); // before we wait for anything: one link a thousand times at once is one price
    const ids = { resourceId, offerId: o.offerId, openId: this.#out.uuid() };
    const quoted = await this.#out.quote(ids);
    if (!quoted || !(await this.#out.fits(quoted.contentHash))) return;
    this.#tidy(this.#notes, (n) => n.at);
    this.#notes.set(ids.openId, { link: o.link, at: now(), ids, quoted });
    return { ...ids, quoted, jws: await shelf.price(ids, visit, quoted.quote) };
  }
  /** The price of an open that nobody has begun here. It binds nobody, and the same open has the same price as long as the data is the same. */
  async noted(ids: Ids): Promise<Quoted | undefined> {
    const n = this.#notes.get(ids.openId);
    if (n && this.#out.now() < n.at + MINUTE)
      return n.ids.resourceId === ids.resourceId && n.ids.offerId === ids.offerId ? n.quoted : undefined;
    const minute = Math.floor(this.#out.now() / MINUTE);
    if (this.#again.minute !== minute) Object.assign(this.#again, { minute, count: 0 });
    if (++this.#again.count > AGAIN) return;
    return this.#out.quote(ids);
  }
}
/** What the program needs to know to take a payment that came with the answer to a visit. */
export type Taking = Ids & { quoted: Quoted };
