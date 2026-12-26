// The rules of the data page: drafts, versions, what stands and what is for sale. One for the whole site.
// Nothing here ever looks into a locked file, and no answer depends on what is in one. Whoever is signed in could otherwise ask until they had it.
import {
  type Company, DATA_TYPES, type Draft, FRONT_MAX, type FrontPage, type FrontPages, frontOf, frontPage, keptFrontPage, keptFrontPages, type PageAtAxp, type Share, type Store, sha256,
} from '@axp/core'; // biome-ignore format: one list
import { z } from 'zod';
import { type Bad, type Data, type Live, type Looked, typed } from './live.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const LIMITS = {
  /** One file, so that it also fits if this object has little computing time on the free plan. */
  file: 2_000_000,
  /** All files that are kept, of the 1 GB of the free plan. */
  storage: 500_000_000,
  bytesADay: 50_000_000,
  /**
   * Of Cloudflare's 1,000 a day. When they are used up, an old version of each page and an old company name can still be put back a few times.
   * Taking a page down is never refused: whatever a stolen login has used up or put back, its text can be taken away. It comes to little, because
   * a page that is down stays down until something is put back.
   */
  writesADay: 200,
  undoing: 3,
  startsADay: 50,
  short: 7 * DAY,
  long: 90 * DAY,
  draft: 90 * DAY,
  names: 365 * DAY,
  /** How often one person may have the publisher's site asked in a day: trying a key, saving it and trying again together. */
  triesADay: 20,
};
/** Names of fields can be data too. */
const FIELDS = { most: 50, long: 60 };
/** A source that failed three times in a row is left alone for ten seconds, and the screen says so. */
const BROKEN = 3;
const REST = 10_000;
/** Visitors may see the page of before for so long: a minute in Cloudflare's storage and one in our own memory. */
const SEEN = 2 * MINUTE;

export interface Outside {
  now(): number;
  /** Wakes this object up later, also after a crash. */
  alarm(at: number): void;
  id(): string;
  putFile(hash: string, body: Uint8Array, type: string): Promise<void>;
  deleteFile(hash: string): Promise<void>;
  putFront(pages: FrontPages): Promise<void>;
  /** What the publisher's command left: the free pages, the list for sale, and what is known about one file without reading it. */
  oldFront(): Promise<FrontPages>;
  oldList(): Promise<Record<string, string>>;
  oldFile(hash: string): Promise<{ size: number; type: string } | null>;
  deleteOldList(): Promise<void>;
  /** The three below ask `Site`. */
  /** `live`: which of these pages are fetched for each open. */
  sell(rev: number, pages: Record<string, string>, live: string[]): Promise<void>;
  tellAxp(): Promise<{ code: string; rev?: number }>;
  pagesAtAxp(): Promise<PageAtAxp[] | 'refused'>;
  /** Asks the publisher's own site. The only step that ever gets a key. */
  look(live: Live, key: string | undefined): Promise<Looked>;
  /** This program's own host names. Null: it stands in front of a site, or could reach what the public can't. Then it takes no key. */
  own: string[] | null;
  /** Wallet and lowest price. They change with a new deploy, and AXP has to hear of it. */
  settings: string;
  /** Typed at AXP before the Install button was pressed. Then there is nothing to take over, and nobody has to say "begin". */
  company: Company | undefined;
  /** Only a word of ours. What a program says about a fault may quote what was in the file. */
  log(what: string): void;
}
interface Page {
  /** The version that shall stand there, and the one that Cloudflare's storage has. */
  now?: number;
  shown?: number;
  versions: number[];
  stopped: boolean;
  /** Taken off the website. */
  down?: boolean;
  /** How many locked rows were free at the last publishing, as the person's browser counted them. */
  share?: Share;
  /** The last change to it, and when every visitor sees it. */
  rev: number;
  seen: number;
  /** The change that took it off sale. Until `Site` has heard of it, it may still be sold. */
  off?: number;
}
interface Version {
  n: number;
  page: string;
  path: string;
  front: FrontPage;
  file?: string;
  share?: Share;
  /** Shall it be sold once it stands there? "Stop selling" can come before that. */
  sells: boolean;
  at: number;
  by: string;
  /** Set when something else took its place. */
  until?: number;
  /** Since when it stands there. Not since it was written: on a page that is down nobody has seen it. */
  stands?: number;
  /** It stood there for more than a day. */
  proven?: boolean;
}
interface File {
  id: string;
  page: string;
  name: string;
  size: number;
  /** Counted by the browser that sent it. */
  rows: number | null;
  type: string;
  hash: string;
  at: number;
  by: string;
  /** Not wholly in the storage yet. */
  coming?: boolean;
  /** Somebody deleted it: gone for good at this time. */
  gone?: number;
  /**
   * Nothing was uploaded: the data is fetched from here for each open, with a key. The two are one thing, never changed, only replaced
   * together with the key. `hash` is then the fingerprint of the id.
   */
  live?: Live;
}
/** A key that is kept, without the key: that lies alone under `key/<file>`. */
interface Kept {
  file: string;
  page: string;
  entry: string;
}
/** How it went with a source the last times. */
interface Health {
  times: number;
  bad?: Bad;
  at: number;
  /** When it last worked, to the hour. */
  good?: number;
}
interface Entry {
  at: number;
  by: string;
  page: string;
  what: 'taken_over' | 'company' | 'published' | 'back' | 'stopped' | 'started' | 'down' | 'deleted' | 'undeleted' | 'removed';
  version?: number;
  /** For "back": when the version that came back was made. */
  of?: number;
  file?: string;
  newFile?: boolean;
  live?: true;
  rows?: number | null;
  check?: Check;
  /** For "company": what stood there before. */
  was?: Company;
}
interface Today {
  day: number;
  bytes: number;
  writes: number;
  starts: number;
  /** Put back after the writes were used up: how often, for each page and for the company (""). */
  undone: Record<string, number>;
  /** Questions to the publisher's site, for each person. */
  tries?: Record<string, number>;
}
/** What the person's browser did before: compared the file, only counted rows because the file was not there, or nothing because they said so. */
type Check = 'compared' | 'counted' | 'anyway' | 'unchecked';
/** What still has to get out of here. Counts up with every change; whatever is behind `want` is due. */
interface Out {
  want: number;
  /** The newest change that the free pages need. */
  frontWant: number;
  front: number;
  sale: number;
  told: number;
  since: number;
  why?: 'storage' | 'site' | 'axp' | 'refused';
  /** The old list of the command is still there. */
  oldList?: boolean;
}

const uuid = z.uuid();
const text = (max: number) => z.string().max(max);
const count = z.int().min(0).max(1_000_000_000);
const share = z.strictObject({ free: count, total: count });
/** A draft may be unfinished, so only its size is looked at. `frontPage` decides when it is published. */
const draft = z.strictObject({
  title: text(1_000),
  text: text(150_000),
  notes: text(150_000),
  caption: text(1_000),
  head: z.array(text(1_000)).max(30),
  rows: z.array(z.array(text(1_000)).max(30)).max(200),
});
const fileName = z
  .string()
  .max(200)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
const seen = z.int().min(1).optional();
const asks = {
  all: z.strictObject({}),
  page: z.strictObject({ page: uuid }),
  history: z.strictObject({ page: uuid.optional(), before: z.int().min(0).optional() }),
  take_over: z.strictObject({}),
  company: z.strictObject({ name: text(200), url: text(1_000) }),
  save: z.strictObject({ page: uuid, draft, file: uuid.optional(), share: share.optional(), base: seen, lost: z.literal(true).optional() }),
  forget: z.strictObject({ page: uuid }),
  publish: z.strictObject({
    page: uuid,
    draft,
    file: uuid.optional(),
    share: share.optional(),
    base: seen,
    check: z.enum(['compared', 'counted', 'anyway', 'unchecked']),
  }),
  back: z.strictObject({ page: uuid, version: z.int().min(1), base: seen }),
  stop: z.strictObject({ page: uuid }),
  start: z.strictObject({ page: uuid }),
  down: z.strictObject({ page: uuid }),
  delete: z.strictObject({ page: uuid, file: uuid }),
  undelete: z.strictObject({ page: uuid, file: uuid }),
  again: z.strictObject({}),
  try: z.strictObject({ page: uuid, address: text(2_000), key: text(4_000) }),
  source: z.strictObject({
    page: uuid,
    address: text(2_000),
    key: text(4_000),
    has: z.array(z.string().min(1).max(FIELDS.long)).min(1).max(FIELDS.most),
    draft,
    base: seen,
  }),
  retry: z.strictObject({ page: uuid }),
  remove: z.strictObject({ page: uuid }),
};
type Asks = { [K in keyof typeof asks]: z.infer<(typeof asks)[K]> };
export const newFile = z.strictObject({
  page: uuid,
  name: fileName,
  rows: count.nullable(),
  type: z.enum(DATA_TYPES as [string, ...string[]]),
});
/** Every answer of this object. `code` is "ok", or a word that the page has a sentence for. */
export type Said = { code: string } & Record<string, unknown>;
class No extends Error {
  readonly said: Said;
  constructor(code: string, more: Record<string, unknown> = {}) {
    super(code);
    this.said = { code, ...more };
  }
}

export class Workbench {
  readonly #store: Store;
  readonly #out: Outside;
  /** Whatever touches Cloudflare's storage goes one after the other: a file must not be deleted while the same one is put in again. */
  #turn: Promise<unknown> = Promise.resolve();
  constructor(store: Store, out: Outside) {
    this.#store = store;
    this.#out = out;
  }
  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#turn.then(work);
    this.#turn = mine.catch(() => {});
    return mine;
  }

  // --- what is written down. Everything written without waiting in between is kept together or not at all.
  #ids = () => this.#store.get<string[]>('ids') ?? [];
  #page = (id: string) => this.#store.get<Page>(`page/${id}`);
  #putPage(id: string, p: Page) {
    if (!this.#page(id)) this.#store.put('ids', [...this.#ids(), id]);
    this.#store.put(`page/${id}`, p);
  }
  #version = (n: number | undefined) => (n === undefined ? undefined : this.#store.get<Version>(`version/${n}`));
  #file = (id: string | undefined) => (id === undefined ? undefined : this.#store.get<File>(`file/${id}`));
  #fileIds = () => this.#store.get<string[]>('files') ?? [];
  /** Bytes in all files together, each upload counted. */
  #used = () => this.#store.get<number>('used') ?? 0;
  #files = () => this.#fileIds().flatMap((id) => this.#file(id) ?? []);
  #putFile(f: File) {
    if (!this.#file(f.id)) {
      this.#store.put('files', [...this.#fileIds(), f.id]);
      this.#store.put('used', this.#used() + f.size);
    }
    this.#store.put(`file/${f.id}`, f);
  }
  #state = (): Out => this.#store.get<Out>('out') ?? { want: 0, frontWant: 0, front: 0, sale: 0, told: 0, since: 0 };
  #put = (o: Partial<Out>) => this.#store.put('out', { ...this.#state(), ...o });
  #next(name: string): number {
    const n = (this.#store.get<number>(`count/${name}`) ?? 0) + 1;
    this.#store.put(`count/${name}`, n);
    return n;
  }
  #log(e: Omit<Entry, 'at'>) {
    this.#store.put<Entry>(`log/${this.#next('log')}`, { at: this.#out.now(), ...e });
  }
  /** What was used today (UTC). */
  #today(): Today {
    const day = Math.floor(this.#out.now() / DAY);
    const had = this.#store.get<Today>('today');
    return had?.day === day ? had : { day, bytes: 0, writes: 0, starts: 0, undone: {} };
  }
  /** Counted before it is done, so that nothing that fails half way is free. */
  #use(o: { bytes?: number; undoing?: string | undefined; down?: boolean }) {
    const had = this.#today();
    const [writes, bytes] = [had.writes + 1, had.bytes + (o.bytes ?? 0)];
    if (writes > LIMITS.writesADay) {
      if (o.down) return;
      const times = o.undoing === undefined ? LIMITS.undoing : (had.undone[o.undoing] ?? 0);
      if (times >= LIMITS.undoing) throw new No('writes_used_up');
      return this.#store.put<Today>('today', { ...had, undone: { ...had.undone, [o.undoing as string]: times + 1 } });
    }
    if (bytes > LIMITS.bytesADay) throw new No('bytes_used_up');
    this.#store.put<Today>('today', { ...had, writes, bytes });
  }
  /** Wakes this object up. Written down too, because Cloudflare forgets an alarm that failed six times. */
  #ring(at: number) {
    this.#store.put('rings', at);
    this.#out.alarm(at);
  }

  /** Something that stands outside has to change. Written in one go with the change itself. */
  #changed(pages: string[], front: boolean): number {
    const o = this.#state();
    const want = o.want + 1;
    const { why: _, ...rest } = o;
    this.#store.put<Out>('out', { ...rest, want, ...(front ? { frontWant: want } : {}), since: this.#out.now() });
    for (const id of pages) this.#putPage(id, { ...(this.#page(id) as Page), rev: want });
    this.#ring(this.#out.now());
    return want;
  }
  // --- keys of the publisher's own site. No answer of this object may ever hold one.
  #keys = () => this.#store.get<Kept[]>('keys') ?? [];
  /** How often "Remove" was pressed on a page. Only for keys that are being tried right now, so it need not outlive this object. */
  readonly #removals = new Map<string, number>();
  #keyOf = (f: File | undefined) => (f?.live ? this.#store.get<string>(`key/${f.id}`) : undefined);
  /** Can it be sold: is all of it there, and its key too? */
  #usable = (f: File | undefined): f is File => !!f && !f.gone && !f.coming && (!f.live || this.#keyOf(f) !== undefined);
  #dropKeys(which: (k: Kept) => boolean) {
    const all = this.#keys();
    const over = all.filter(which);
    if (!over.length) return;
    for (const k of over) {
      this.#store.delete(`key/${k.file}`);
      this.#store.delete(`health/${k.file}`);
    }
    this.#store.put('keys', all.filter((k) => !over.includes(k))); // biome-ignore format: one thing
  }
  /** Until when drafts keep a key: a week after it was typed. Not after the last save: whoever saves again and again would keep an old one for good, unseen. */
  #draftsHold(): Map<string, number> {
    const until = new Map<string, number>();
    for (const key of this.#store.get<string[]>('drafts') ?? []) {
      const d = this.#store.get<{ file?: string }>(key);
      const f = this.#file(d?.file);
      if (f?.live) until.set(f.id, f.at + LIMITS.short);
    }
    return until;
  }
  /**
   * The one rule for how long a key lives: only while its source is in a page's version of now, in the one that is still shown or sold, or in a
   * draft, and there for seven days after it was typed. Asked again after every step, so that nothing is left behind wherever it stopped.
   */
  #sweep() {
    if (!this.#keys().length) return;
    const now = this.#out.now();
    const kept = new Set(this.#store.get<string[]>('selling') ?? []);
    for (const id of this.#ids()) for (const n of [this.#page(id)?.now, this.#page(id)?.shown]) kept.add(this.#version(n)?.file ?? '');
    for (const [file, until] of this.#draftsHold()) if (now < until) kept.add(file);
    this.#dropKeys((k) => !kept.has(k.file) || !!this.#file(k.file)?.gone || !this.#file(k.file));
  }
  /** Counted before the site is asked. */
  #tryOnce(who: string) {
    const today = this.#today();
    const times = today.tries?.[who] ?? 0;
    if (times >= LIMITS.triesADay) throw new No('tries_used_up');
    this.#store.put<Today>('today', { ...today, tries: { ...today.tries, [who]: times + 1 } });
  }
  /** What somebody typed, or a word why it can't be used. */
  #typed(o: { page: string; address: string; key: string }): string {
    this.#known(o.page);
    if (!this.#out.own) throw new No('no_live_here');
    const ok = typed(o.address, o.key, this.#out.own);
    if ('why' in ok) throw new No('source', { ...ok });
    return ok.address;
  }
  #went(file: string, bad?: Bad) {
    const now = this.#out.now();
    const had = this.#store.get<Health>(`health/${file}`);
    if (!bad && had && !had.times && now < (had.good ?? 0) + HOUR) return; // nothing new, and each word costs a write
    if (this.#keys().every((k) => k.file !== file)) return; // removed while we asked
    this.#store.put<Health>(
      `health/${file}`,
      bad ? { ...had, times: (had?.times ?? 0) + 1, bad, at: now } : { times: 0, at: now, good: now },
    );
  }
  /**
   * The data of this moment for one open, or null. Only for exactly the entry that `Site` has on sale. Not in turn with the writing: a slow site
   * must not hold up "Stop selling". The key is used here and goes back to nobody.
   */
  async fresh(page: string, entry: string): Promise<Data | null> {
    const kept = this.#keys().find((k) => k.page === page && k.entry === entry);
    const f = this.#file(kept?.file);
    const key = this.#keyOf(f);
    if (!f?.live || f.gone || key === undefined || !this.#out.own) return null;
    const had = this.#store.get<Health>(`health/${f.id}`);
    if (had && had.times >= BROKEN && this.#out.now() < had.at + REST) return null;
    const r = await this.#out.look(f.live, key);
    if ('why' in r) {
      this.#went(f.id, r);
      this.#out.log(`live data: ${r.why}`);
      return null;
    }
    this.#went(f.id);
    return { body: r.body, type: r.type };
  }

  /** What is for sale: only a file that belongs to the text which stands there now. */
  #onSale(): File[] {
    return this.#ids().flatMap((id) => {
      const p = this.#page(id) as Page;
      const file = this.#file(this.#version(p.shown)?.file);
      return !p.stopped && !p.down && this.#usable(file) ? [file] : [];
    });
  }

  /**
   * Brings everything outside to where it should be: first the free pages, then what is for sale, then AXP. Each step can be done twice without
   * harm, and is written down only when it is done. So it doesn't matter where it stops.
   */
  async #push(): Promise<void> {
    const start = this.#state();
    if (start.front < start.frontWant) {
      const standing = this.#ids().flatMap((id) => {
        const v = this.#version((this.#page(id) as Page).now);
        return v && !(this.#page(id) as Page).down ? [v] : [];
      });
      const from = this.#store.get<Company>('company');
      try {
        await this.#out.putFront(Object.fromEntries(standing.map((v) => [v.path, { ...v.front, ...(from ? { from } : {}), id: v.page }])));
      } catch {
        // "Stop selling" must get through also on a day when the storage takes nothing.
        await this.#sell().catch(() => {});
        throw this.#stuck('storage');
      }
      const now = this.#out.now();
      for (const v of standing) {
        const p = this.#page(v.page) as Page; // read again: somebody may have pressed "Stop selling" while we waited
        const renamed = p.rev > start.front && p.rev <= start.frontWant;
        if (p.shown === v.n && !renamed) continue;
        const { sells, ...rest } = this.#version(v.n) as Version;
        if (!p.down) this.#store.put<Version>(`version/${v.n}`, { ...rest, sells, stands: rest.stands ?? now });
        this.#putPage(v.page, { ...p, shown: v.n, stopped: sells && p.shown !== v.n ? false : p.stopped, seen: now + SEEN });
      }
      // A new number, because what is for sale follows what stands there, and `Site` listens only to a higher one.
      this.#put({ front: start.frontWant, want: this.#state().want + 1 });
    }
    await this.#sell();
    if (this.#state().oldList) {
      await this.#at('storage', () => this.#out.deleteOldList());
      this.#put({ oldList: false });
    }
    if (this.#state().told < this.#state().want) {
      const r = await this.#at('axp', () => this.#out.tellAxp());
      if (r.code !== 'told' || r.rev === undefined) throw this.#stuck(r.code === 'refused' ? 'refused' : 'axp');
      this.#put({ told: Math.max(this.#state().told, r.rev) });
    }
    const { why: _, ...good } = this.#state();
    this.#store.put('out', good);
  }
  async #sell(): Promise<void> {
    const { want, sale } = this.#state();
    if (sale >= want) return;
    const files = this.#onSale();
    const list = Object.fromEntries(files.map((f) => [f.page, f.hash]));
    const live = files.filter((f) => f.live);
    await this.#at('site', () => this.#out.sell(want, list, live.map((f) => f.page))); // biome-ignore format: one step
    if (this.#state().sale < want) this.#store.put('selling', live.map((f) => f.id)); // biome-ignore format: one thing
    this.#put({ sale: Math.max(this.#state().sale, want) });
    this.#sweep();
  }
  #stuck(why: NonNullable<Out['why']>): Error {
    this.#put({ why });
    return new Error(why);
  }
  async #at<T>(where: NonNullable<Out['why']>, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch {
      throw this.#stuck(where);
    }
  }
  #due = () => {
    const o = this.#state();
    return o.front < o.frontWant || o.sale < o.want || o.told < o.want || !!o.oldList;
  };
  /** When to try again: every ten seconds at first, then each hour, and after a day once a day. */
  #later(): number {
    const now = this.#out.now();
    const age = now - this.#state().since;
    const next = now + (!this.#due() || age >= DAY ? DAY : age < 5 * MINUTE ? 10_000 : HOUR);
    // A key that only a draft still holds goes on time.
    const ends = [...this.#draftsHold()].flatMap(([file, until]) =>
      until > now && this.#keyOf(this.#file(file)) !== undefined ? [until] : [],
    );
    return Math.min(next, ...ends);
  }
  /** Rings by itself. The next time is set before anything is done: Cloudflare gives up on an alarm that failed six times. */
  async wake(): Promise<void> {
    this.#ring(this.#later());
    try {
      this.#newSettings();
      this.#sweep();
      await this.#inTurn(async () => {
        if (this.#due()) await this.#push();
        if (this.#out.now() < (this.#store.get<number>('cleaned') ?? 0) + HOUR) return;
        await this.#clean();
        this.#store.put('cleaned', this.#out.now());
      });
    } catch (error) {
      this.#out.log(`desk: ${/^(storage|site|axp|refused)$/.test((error as Error).message) ? (error as Error).message : 'fault'}`);
    }
    this.#ring(this.#later());
  }

  #newSettings() {
    if (!this.#store.get('taken') || this.#store.get('settings') === this.#out.settings) return;
    this.#store.put('settings', this.#out.settings);
    this.#changed([], false);
  }

  /** Forgets what is past its time. A file goes only when no kept version needs it, and seven days after anybody could last buy it. */
  async #clean(): Promise<void> {
    const now = this.#out.now();
    for (const id of this.#ids()) {
      const p = this.#page(id) as Page;
      const over = p.versions.filter((n) => n !== p.now && n !== p.shown && now >= (this.#version(n)?.until ?? now));
      if (!over.length) continue;
      for (const n of over) this.#store.delete(`version/${n}`);
      this.#putPage(id, { ...p, versions: p.versions.filter((n) => !over.includes(n)) });
    }
    const needed = new Set(this.#ids().flatMap((id) => (this.#page(id) as Page).versions.map((n) => this.#version(n)?.file)));
    const all = this.#files();
    const left = new Map<string, number>();
    for (const f of all) left.set(f.hash, (left.get(f.hash) ?? 0) + 1);
    // A source that was removed stays as a line without its key while a version of the page names it.
    const over = all.filter((f) => (f.gone && !f.live ? now >= f.gone : !needed.has(f.id) && now >= f.at + LIMITS.short));
    // Marked first, in one go: from here on nobody can publish one of them or take it back while the storage is being asked.
    for (const f of over) this.#putFile({ ...f, gone: Math.min(f.gone ?? now, now) });
    for (const f of over.slice(0, 100)) {
      const others = (left.get(f.hash) as number) - 1;
      if (!others && !f.live) await this.#out.deleteFile(f.hash); // only with the last upload of the same file
      left.set(f.hash, others);
      this.#store.put('used', this.#used() - f.size);
      this.#store.delete(`file/${f.id}`);
      this.#store.put(
        'files',
        this.#fileIds().filter((x) => x !== f.id),
      );
    }
    for (const key of this.#store.get<string[]>('drafts') ?? [])
      if (now >= (this.#store.get<{ at: number }>(key)?.at ?? 0) + LIMITS.draft) this.#forget(key);
    this.#sweep();
    // Names of people are kept for a year.
    let old = (this.#store.get<number>('log_from') ?? 0) + 1;
    for (let e = this.#store.get<Entry>(`log/${old}`); e && now >= e.at + LIMITS.names; e = this.#store.get<Entry>(`log/${++old}`))
      this.#store.delete(`log/${old}`);
    this.#store.put('log_from', old - 1);
    for (const f of this.#files()) if (f.by && now >= f.at + LIMITS.names) this.#putFile({ ...f, by: '' });
    for (const n of this.#ids().flatMap((id) => (this.#page(id) as Page).versions)) {
      const v = this.#version(n);
      if (v?.by && now >= v.at + LIMITS.names) this.#store.put(`version/${n}`, { ...v, by: '' });
    }
  }

  /** One question or order of a person who is signed in. Any fault becomes a word: the text of an error may quote what somebody typed. */
  async ask(who: string, what: string, body: string): Promise<Said> {
    try {
      if (!Object.hasOwn(asks, what)) return { code: 'unknown' };
      const name = what as keyof Asks;
      let o: unknown;
      try {
        o = asks[name].parse(JSON.parse(body || '{}'));
      } catch {
        return { code: 'not_readable' };
      }
      if (!this.#store.get('taken') && !['all', 'take_over'].includes(name)) return { code: 'not_taken_over' };
      return await (this.#do[name] as (who: string, o: unknown) => Promise<Said> | Said)(who, o);
    } catch (error) {
      if (error instanceof No) return error.said;
      this.#out.log(`desk: ${what} failed`);
      return { code: 'try_again' };
    }
  }

  /** A file for one page. Its number counts only for that page: a dear file must not be sold on a cheap one. */
  async upload(who: string, about: unknown, body: Uint8Array): Promise<Said> {
    try {
      const o = newFile.safeParse(about);
      if (!o.success) return { code: 'not_readable' };
      if (!this.#store.get('taken')) return { code: 'not_taken_over' };
      if (!body.length || body.length > LIMITS.file) return { code: 'file_size' };
      this.#known(o.data.page);
      return await this.#inTurn(async () => {
        // Counted in full, also when the same file is there already. Saying so would tell somebody who guessed it right.
        if (this.#used() + body.length > LIMITS.storage) return { code: 'storage_full' };
        this.#use({ bytes: body.length });
        const f: File = { ...o.data, id: this.#out.id(), size: body.length, hash: await sha256(body), at: this.#out.now(), by: who };
        this.#putFile({ ...f, coming: true }); // before it is in the storage, so that nothing lies there that nobody knows of
        await this.#out.putFile(f.hash, body, f.type);
        this.#putFile(f);
        return { code: 'ok', file: f.id };
      });
    } catch (error) {
      if (error instanceof No) return error.said;
      this.#out.log('desk: upload failed');
      return { code: 'try_again' };
    }
  }

  #atAxp = () => this.#store.get<{ at: number; pages: PageAtAxp[]; silent?: 'refused' | 'no_answer' }>('axp');
  /** AXP's list of pages, asked at most once a minute. When AXP is silent the last one stays. */
  async #refresh(): Promise<void> {
    const had = this.#atAxp();
    if (had && this.#out.now() < had.at + (had.silent ? 10_000 : MINUTE)) return;
    const pages = await this.#out.pagesAtAxp().catch(() => 'no_answer' as const);
    const at = this.#out.now();
    this.#store.put('axp', typeof pages === 'string' ? { at, pages: had?.pages ?? [], silent: pages } : { at, pages });
  }
  #known(id: string): PageAtAxp | undefined {
    const there = this.#atAxp()?.pages.find((p) => p.id === id);
    if (!there && !this.#page(id)) throw new No('no_such_page');
    return there;
  }
  #draftKey = (who: string, page: string) => `draft/${page}/${who}`;
  #forget(key: string) {
    this.#store.delete(key);
    this.#store.put(
      'drafts',
      (this.#store.get<string[]>('drafts') ?? []).filter((k) => k !== key),
    );
  }

  /** What the screen says about a page. Worked out each time, so it can't be out of date. */
  #stateOf(id: string, there: PageAtAxp | undefined): { state: string; why?: string } {
    const p = this.#page(id);
    const v = this.#version(p?.now);
    if (!p || !v) return { state: 'draft' };
    const o = this.#state();
    const axp = this.#atAxp();
    const coming = p.now !== p.shown;
    if ((p.down || (p.stopped && !(coming && v.sells))) && o.sale < (p.off ?? 0)) return { state: 'stopping' };
    if (p.down) return { state: 'down' };
    if (p.stopped && !(coming && v.sells))
      return { state: 'stopped', ...(this.#usable(this.#file(v.file)) ? {} : { why: this.#file(v.file)?.live ? 'removed' : 'deleted' }) };
    if (axp && !axp.silent && !there) return { state: 'needs', why: 'gone_at_axp' };
    if (there && there.path !== v.path) return { state: 'needs', why: 'other_path' };
    const waits = coming || o.sale < p.rev || o.told < p.rev;
    if (waits && o.why === 'refused') return { state: 'needs', why: 'refused' };
    if (waits && this.#out.now() - o.since >= DAY) return { state: 'needs', why: o.why ?? 'axp' };
    if (waits) return { state: 'going', ...(o.why ? { why: o.why } : {}) };
    if ((this.#store.get<Health>(`health/${v.file}`)?.times ?? 0) >= BROKEN) return { state: 'needs', why: 'source' };
    return { state: this.#out.now() < p.seen ? 'going' : 'live' };
  }
  #aboutFile(f: File | undefined) {
    if (!f) return undefined;
    const about = { id: f.id, name: f.name, size: f.size, rows: f.rows, at: f.at, by: f.by, ...(f.gone ? { gone: f.gone } : {}) };
    if (!f.live) return about;
    const { times = 0, bad, good } = this.#store.get<Health>(`health/${f.id}`) ?? ({} as Partial<Health>);
    return { ...about, live: { ...f.live, key: this.#keyOf(f) !== undefined, times, ...(bad ? { bad } : {}), ...(good ? { good } : {}) } };
  }
  /** Somebody else published since this person's screen was drawn. */
  #sameBase(p: Page | undefined, base: number | undefined) {
    const v = this.#version(p?.now);
    if (v && v.n !== base) throw new No('other_version', { now: v.n, by: v.by, at: v.at });
  }

  #proven = (v: Version) => !!v.proven || (v.stands !== undefined && this.#out.now() - v.stands > DAY);
  /** Makes this the version that shall stand there. */
  #newVersion(
    who: string,
    v: Pick<Version, 'page' | 'path' | 'front' | 'file' | 'share' | 'sells'>,
    why: Pick<Entry, 'what' | 'of' | 'check' | 'newFile'>,
  ) {
    const now = this.#out.now();
    const p = this.#page(v.page) ?? { versions: [], stopped: true, rev: 0, seen: 0 };
    const before = this.#version(p.now);
    if (before) {
      const proven = this.#proven(before);
      this.#store.put<Version>(`version/${before.n}`, { ...before, proven, until: now + (proven ? LIMITS.long : LIMITS.short) });
    }
    const n = this.#next('version');
    this.#store.put<Version>(`version/${n}`, { ...v, n, at: now, by: who });
    const { down: _, ...rest } = p; // the share of last time stays when nobody counted this time
    this.#putPage(v.page, { ...rest, now: n, versions: [...p.versions, n], ...(v.share ? { share: v.share } : {}) });
    const file = this.#file(v.file);
    this.#log({
      by: who,
      page: v.page,
      version: n,
      rows: file?.rows ?? null,
      ...(file ? { file: file.name } : {}),
      ...(file?.live ? { live: true } : {}),
      ...why,
    });
    this.#changed([v.page], true);
  }
  /** Would all free pages together be right, with this one in it? */
  #fits(id: string, path: string, front: FrontPage) {
    const others = this.#ids().flatMap((x) => {
      const p = this.#page(x) as Page;
      const v = this.#version(p.now);
      return v && !p.down && x !== id ? [v] : [];
    });
    if (others.some((v) => v.path === path)) throw new No('path_taken', { path });
    const all = Object.fromEntries([...others.map((v) => [v.path, { ...v.front, id: v.page }]), [path, { ...front, id }]]);
    if (!keptFrontPages.safeParse(all).success) throw new No(others.length < 50 ? 'path_not_usable' : 'too_many_pages');
    if (new TextEncoder().encode(JSON.stringify(all)).length > FRONT_MAX) throw new No('text_too_long');
  }
  /** Off sale at once: `Site` is asked now and not when the alarm rings. */
  async #offSaleNow(): Promise<Said> {
    await this.#sell().catch(() => this.#out.log('desk: Site gave no answer'));
    const { sale, want } = this.#state();
    return { code: sale >= want ? 'ok' : 'trying' };
  }
  #stop(id: string) {
    const p = this.#page(id) as Page;
    this.#putPage(id, { ...p, stopped: true, off: this.#state().want + 1 }); // the number that `#changed` gives right after this
    // Also every version that may still be on its way, not only the newest: none may start the sale when it arrives.
    for (const v of p.versions.map(this.#version)) if (v?.sells) this.#store.put<Version>(`version/${v.n}`, { ...v, sells: false });
  }

  readonly #do: { [K in keyof Asks]: (who: string, o: Asks[K]) => Promise<Said> | Said } = {
    all: async () => {
      if (!this.#store.get('taken')) {
        const [front, list] = await Promise.all([this.#out.oldFront(), this.#out.oldList()]);
        // Also when there is nothing, a person says "begin": for a minute Cloudflare's storage may still say "nothing" about what was just put in.
        const found = Object.entries(front).map(([path, p]) => ({
          id: p.id,
          path,
          title: p.title,
          locked: Object.hasOwn(list, p.id),
          company: p.from.name,
        }));
        const from = frontPage.shape.from.safeParse(this.#out.company);
        if (!found.length && from.success && !this.#store.get('taken')) {
          this.#store.put('company', from.data);
          this.#store.put('company_at', this.#out.now());
          this.#begin();
        }
        if (!this.#store.get('taken')) return { code: 'ok', found };
      }
      if ((this.#store.get<number>('rings') ?? 0) < this.#out.now() - MINUTE) this.#ring(this.#out.now()); // Cloudflare gave up on it
      this.#newSettings();
      await this.#refresh();
      const axp = this.#atAxp();
      const ids = [...new Set([...(axp?.pages ?? []).map((p) => p.id), ...this.#ids()])];
      const pages = ids.map((id) => {
        const there = axp?.pages.find((p) => p.id === id);
        const p = this.#page(id);
        const v = this.#version(p?.now);
        const from = this.#store.get<Company>('company');
        return {
          id,
          path: v?.path ?? there?.path,
          title: v?.front.title ?? there?.title,
          ...(there ? { price: there.price, pathAtAxp: there.path } : {}),
          ...this.#stateOf(id, there),
          ...(v
            ? { now: v.n, at: v.at, by: v.by, front: { ...v.front, ...(from ? { from } : {}) }, file: this.#aboutFile(this.#file(v.file)) }
            : {}),
          ...(p?.share ? { share: p.share } : {}),
        };
      });
      const { bytes, writes } = this.#today();
      return {
        code: 'ok',
        company: this.#store.get('company') ?? null,
        pages,
        axp: axp?.silent ?? 'ok',
        room: { used: this.#used(), bytes, writes },
        limits: LIMITS,
      };
    },
    page: (who, o) => {
      this.#known(o.page);
      type Kept = { draft: Draft; file?: string; share?: Share; base?: number; lost?: true; at: number };
      const { file: id, share, lost, ...d } = this.#store.get<Kept>(this.#draftKey(who, o.page)) ?? ({} as Partial<Kept>);
      const file = this.#file(id);
      // Without its file the draft would go live with the old data. So the screen has to ask, and what was counted no longer counts.
      const gone = !!lost || (!!id && !this.#usable(file));
      const v = this.#version(this.#page(o.page)?.now);
      return {
        code: 'ok',
        ...(d.draft ? { draft: { ...d, ...(gone ? { lost: true } : { file: this.#aboutFile(file), share }) } } : {}),
        // The numbers of the newest version, so that a screen that was open for long can catch up.
        ...(v ? { now: v.n } : {}),
        files: this.#files()
          .filter((f) => f.page === o.page && !f.coming && !f.live)
          .map((f) => this.#aboutFile(f))
          .reverse(),
      };
    },
    history: (_, o) => {
      const entries: unknown[] = [];
      let n = Math.min((o.before ?? Number.MAX_SAFE_INTEGER) - 1, this.#store.get<number>('count/log') ?? 0);
      for (let looked = 0; n > 0 && entries.length < 100 && looked < 5_000; n--, looked++) {
        const e = this.#store.get<Entry>(`log/${n}`);
        if (!e) break;
        if (o.page && e.page && e.page !== o.page) continue;
        const v = this.#version(e.version);
        const file = this.#file(v?.file);
        const now = !!v && this.#page(e.page)?.now === v.n;
        entries.push({ ...e, n, now, kept: !!v && !now && (!v.file || (!!file && (!!file.live || !file.gone))) });
      }
      return { code: 'ok', entries, ...(n > 0 && this.#store.get(`log/${n}`) ? { more: n + 1 } : {}) };
    },
    take_over: async (who) => {
      if (this.#store.get('taken')) return { code: 'ok' };
      const [front, list] = await Promise.all([this.#out.oldFront(), this.#out.oldList()]);
      const files = new Map<string, { size: number; type: string } | null>();
      for (const [id, hash] of Object.entries(list)) files.set(id, await this.#out.oldFile(hash));
      if (this.#store.get('taken')) return { code: 'ok' }; // somebody else pressed it while we looked
      const now = this.#out.now();
      const [first] = Object.values(front);
      if (first) {
        this.#store.put('company', first.from);
        this.#store.put('company_at', now);
        this.#log({ by: who, page: '', what: 'taken_over' });
      }
      for (const [id, about] of files)
        if (about)
          this.#putFile({
            id: this.#idOf(id),
            page: id,
            name: 'Put in with the command',
            rows: null,
            ...about,
            hash: list[id] as string,
            at: now,
            by: who,
          });
      for (const [path, { id, ...page }] of Object.entries(front)) {
        const n = this.#next('version');
        const sells = !!files.get(id);
        this.#store.put<Version>(`version/${n}`, {
          n,
          stands: now,
          page: id,
          path,
          front: page,
          sells,
          at: now,
          by: who,
          ...(sells ? { file: this.#idOf(id) } : {}),
        });
        this.#putPage(id, { now: n, shown: n, versions: [n], stopped: !sells, rev: 0, seen: 0 });
      }
      this.#begin(!!Object.keys(list).length);
      return { code: 'ok' };
    },
    company: (who, o) => {
      const from = frontPage.shape.from.safeParse(o);
      if (!from.success) return { code: 'text', issues: from.error.issues.map((i) => ({ at: ['from', ...i.path], message: i.message })) };
      const had = this.#store.get<Company>('company');
      if (had?.name === from.data.name && had.url === from.data.url) return { code: 'ok' };
      const standing = this.#ids().filter((id) => this.#page(id)?.now && !this.#page(id)?.down);
      // A name that stood there for a day can be put back also when the writes are used up.
      const proven = this.#store.get<Company[]>('companies') ?? [];
      const same = (c: Company) => c.name === from.data.name && c.url === from.data.url;
      const back = proven.some(same);
      if (standing.length) this.#use({ undoing: back ? '' : undefined });
      const now = this.#out.now();
      if (had && now - (this.#store.get<number>('company_at') ?? now) > DAY)
        this.#store.put('companies', [had, ...proven.filter((c) => c.name !== had.name || c.url !== had.url)].slice(0, 5));
      this.#store.put('company', from.data);
      this.#store.put('company_at', now);
      this.#log({ by: who, page: '', what: 'company', ...(had ? { was: had } : {}) });
      if (standing.length) this.#changed(standing, true);
      return { code: 'ok' };
    },
    save: (who, o) => {
      this.#known(o.page);
      const { page, ...rest } = o;
      if (o.file && this.#file(o.file)?.page !== page) return { code: 'no_file' };
      const key = this.#draftKey(who, page);
      const keys = this.#store.get<string[]>('drafts') ?? [];
      if (!keys.includes(key)) this.#store.put('drafts', [...keys, key]);
      this.#store.put(key, { ...rest, at: this.#out.now() });
      this.#sweep();
      return { code: 'ok' };
    },
    forget: (who, o) => {
      this.#forget(this.#draftKey(who, o.page));
      this.#sweep();
      return { code: 'ok' };
    },
    publish: async (who, o) => {
      await this.#refresh();
      const there = this.#known(o.page);
      const p = this.#page(o.page);
      const before = this.#version(p?.now);
      this.#sameBase(p, o.base);
      const from = this.#store.get<Company>('company');
      if (!from) throw new No('no_company');
      const path = there?.path ?? before?.path;
      if (!path) throw new No('no_such_page');
      const front = keptFrontPage.safeParse(frontOf(o.draft, from));
      if (!front.success)
        throw new No('text', { issues: front.error.issues.slice(0, 20).map((i) => ({ at: i.path, message: i.message })) });
      this.#fits(o.page, path, front.data);
      const file = this.#file(o.file ?? before?.file);
      if (!file || file.page !== o.page || file.coming || (o.file && file.gone)) throw new No('no_file');
      if (o.file && !this.#usable(file)) throw new No('no_key');
      const newFile = file.id !== before?.file;
      this.#use({});
      const sells = newFile || (!!p && !p.stopped && !p.down) || (!!before?.sells && p?.now !== p?.shown);
      this.#newVersion(
        who,
        { page: o.page, path, front: front.data, file: file.id, ...(o.share ? { share: o.share } : {}), sells },
        { what: 'published', check: o.check, newFile },
      );
      this.#forget(this.#draftKey(who, o.page));
      return { code: 'ok' };
    },
    back: (who, o) => {
      const p = this.#page(o.page);
      const v = this.#version(o.version);
      if (!p || !v || v.page !== o.page || v.n === p.now) throw new No('no_such_version');
      this.#sameBase(p, o.base);
      // The key of an old source is gone, and whoever puts a text back must not lose a good one. So if either has a source, only the text comes back.
      const [then, today] = [this.#file(v.file), this.#file(this.#version(p.now)?.file)];
      const file = then?.live || (today?.live && !today.gone) ? today : then;
      if (!file || (file.gone && !then?.live)) throw new No('no_file');
      const path = this.#known(o.page)?.path ?? v.path;
      this.#fits(o.page, path, v.front);
      // Only something that stood there for a day may go beyond the day's writes. Otherwise a thief puts their own false version back.
      this.#use({ undoing: v.proven ? o.page : undefined });
      // Never starts a sale that was stopped: the person asked for the old page, and may not think of the money.
      const sells = (!p.stopped && !p.down) || (!!this.#version(p.now)?.sells && p.now !== p.shown);
      const { front, share } = v;
      this.#newVersion(who, { page: o.page, path, front, file: file.id, ...(share ? { share } : {}), sells }, { what: 'back', of: v.at });
      return { code: 'ok' };
    },
    stop: async (who, o) => {
      const p = this.#page(o.page);
      if (!p?.now) throw new No('no_such_page');
      if (!p.stopped || this.#version(p.now)?.sells) {
        this.#stop(o.page);
        this.#log({ by: who, page: o.page, what: 'stopped' });
        this.#changed([o.page], false);
      }
      return this.#offSaleNow();
    },
    start: (who, o) => {
      const p = this.#page(o.page);
      const v = this.#version(p?.now);
      if (!p || !v || p.down) throw new No('no_such_page');
      const file = this.#file(v.file);
      if (!file || file.gone) throw new No('no_file');
      if (!this.#usable(file)) throw new No('no_key');
      const today = this.#today();
      if (today.starts >= LIMITS.startsADay) throw new No('starts_used_up');
      this.#store.put('today', { ...today, starts: today.starts + 1 });
      this.#store.put<Version>(`version/${v.n}`, { ...v, sells: true });
      if (p.now === p.shown) this.#putPage(o.page, { ...p, stopped: false });
      this.#log({ by: who, page: o.page, what: 'started' });
      this.#changed([o.page], false);
      return { code: 'ok' };
    },
    down: async (who, o) => {
      const p = this.#page(o.page);
      if (!p?.now) throw new No('no_such_page');
      if (!p.down) {
        this.#use({ down: true });
        this.#stop(o.page);
        // From here on it stands no longer, so its time doesn't go on.
        const v = this.#version(p.shown);
        if (v) {
          const { stands: _, ...rest } = this.#version(v.n) as Version;
          this.#store.put<Version>(`version/${v.n}`, { ...rest, proven: this.#proven(v) });
        }
        this.#putPage(o.page, { ...(this.#page(o.page) as Page), down: true });
        this.#log({ by: who, page: o.page, what: 'down' });
        this.#changed([o.page], true);
      }
      return this.#offSaleNow();
    },
    delete: async (who, o) => {
      const f = this.#file(o.file);
      if (!f || f.page !== o.page || f.live) throw new No('no_file'); // a source is removed, with its key
      if (!f.gone) {
        this.#putFile({ ...f, gone: this.#out.now() + LIMITS.short });
        this.#log({ by: who, page: o.page, what: 'deleted', file: f.name });
        const p = this.#page(o.page);
        if (p && [p.now, p.shown].some((n) => this.#version(n)?.file === f.id)) {
          // With only the old data deleted, the new data that is on its way still goes on sale when it arrives.
          if (this.#version(p.now)?.file === f.id) this.#stop(o.page);
          this.#changed([o.page], false);
          return this.#offSaleNow();
        }
      }
      return { code: 'ok' };
    },
    undelete: (who, o) => {
      const f = this.#file(o.file);
      if (!f || f.page !== o.page || f.live || (f.gone && f.gone <= this.#out.now())) throw new No('no_file');
      if (f.gone) {
        const { gone: _, ...rest } = f;
        this.#putFile(rest);
        this.#log({ by: who, page: o.page, what: 'undeleted', file: f.name });
      }
      return { code: 'ok' };
    },
    again: () => {
      this.#put({ since: this.#out.now() });
      this.#ring(this.#out.now());
      return { code: 'ok' };
    },
    /** Asks once with what was typed, and keeps nothing of it. */
    try: async (who, o) => {
      const address = this.#typed(o);
      this.#tryOnce(who);
      const from = this.#out.now();
      const r = await this.#out.look({ address, has: [] }, o.key);
      const ms = this.#out.now() - from;
      if ('why' in r) return { code: 'source', ...r };
      const usable = r.fields.filter((f) => f && f.length <= FIELDS.long);
      if (!usable.length) return { code: 'source', why: 'no_fields' };
      // Does everybody get the same without a key?
      const free = await this.#out.look({ address, has: r.fields }, undefined);
      return { code: 'ok', host: new URL(address).host, fields: usable.slice(0, FIELDS.most), more: r.fields.length - Math.min(usable.length, FIELDS.most), size: r.body.length, ms, free: !('why' in free) };
    }, // biome-ignore format: long lines
    /** Saves address, fields and key as one new source, in this person's draft. Publishing puts it on sale. */
    source: async (who, o) => {
      const address = this.#typed(o);
      this.#tryOnce(who);
      const live: Live = { address, has: [...new Set(o.has)] };
      const removals = this.#removals.get(o.page);
      const r = await this.#out.look(live, o.key);
      if ('why' in r) return { code: 'source', ...r };
      const id = this.#out.id();
      const hash = await sha256(id);
      // The site had seconds to answer. Whoever pressed "Remove" meanwhile was told that every key is gone, and a page may be gone too.
      if (this.#removals.get(o.page) !== removals) throw new No('removed_meanwhile');
      this.#known(o.page);
      // Together or not at all: the source, its key, and the draft that holds it.
      this.#putFile({ id, page: o.page, name: new URL(address).host, size: 0, rows: null, type: r.type, hash, at: this.#out.now(), by: who, live });
      this.#store.put(`key/${id}`, o.key);
      this.#store.put('keys', [...this.#keys(), { file: id, page: o.page, entry: hash }]);
      this.#went(id);
      const said = await this.#do.save(who, { page: o.page, draft: o.draft, file: id, ...(o.base === undefined ? {} : { base: o.base }) });
      return said.code === 'ok' ? { code: 'ok', file: this.#aboutFile(this.#file(id)) } : said;
    }, // biome-ignore format: long line
    /** Asks once more with the source that is saved. */
    retry: async (who, o) => {
      this.#known(o.page);
      const f = this.#file(this.#version(this.#page(o.page)?.now)?.file);
      const key = this.#keyOf(f);
      if (!f?.live || f.gone || key === undefined) throw new No('no_key');
      if (!this.#out.own) throw new No('no_live_here');
      this.#tryOnce(who);
      const r = await this.#out.look(f.live, key);
      if ('why' in r) {
        this.#went(f.id, r);
        return { code: 'source', ...r };
      }
      this.#went(f.id);
      return { code: 'ok' };
    },
    /** Off sale and every key of this page gone, also in drafts. Never refused, and it can't be undone. */
    remove: async (who, o) => {
      this.#removals.set(o.page, (this.#removals.get(o.page) ?? 0) + 1);
      const p = this.#page(o.page);
      const mine = this.#keys().filter((k) => k.page === o.page).map((k) => k.file); // biome-ignore format: one line
      if (!p && !mine.length) throw new No('no_such_page');
      if (!mine.length) return this.#offSaleNow();
      this.#dropKeys((k) => mine.includes(k.file));
      for (const id of mine) this.#putFile({ ...(this.#file(id) as File), gone: this.#out.now() });
      this.#log({ by: who, page: o.page, what: 'removed', file: this.#file(mine.at(-1))?.name ?? '' });
      if (!p || ![p.now, p.shown].some((n) => mine.includes(this.#version(n)?.file ?? ''))) return { code: 'ok' };
      // New data that is on its way still goes on sale when it arrives.
      if (mine.includes(this.#version(p.now)?.file ?? '')) this.#stop(o.page);
      this.#changed([o.page], false);
      return this.#offSaleNow();
    },
  };
  /** A number for the file that the command left on this page: the page's own, so that doing it twice finds the same one. */
  #idOf = (page: string) => page;
  /** From now on this object alone says what stands there and what is for sale. */
  #begin(oldList = false) {
    this.#store.put('taken', true);
    if (oldList) this.#put({ oldList: true });
    this.#changed(this.#ids(), false);
  }
}
