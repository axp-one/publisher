import { z } from 'zod';
import { publicPath } from './messages.ts';

// The public page on an address of its own. The publisher writes plain text; we make the HTML (front-html.ts), so nothing they paste can become code.
const text = (max: number) => z.string().trim().min(1).max(max);
const cell = z.string().trim().max(300);
type Shape = typeof z.strictObject;
const page = (object: Shape) => object({
  title: text(200),
  /** The company, and its own website. */
  from: object({ name: text(100), url: z.url({ protocol: /^https$/ }).max(500) }),
  text: z.array(text(3000)).min(1).max(40),
  /** A few rows that everybody gets for free. */
  sample: object({ caption: text(300).optional(), head: z.array(cell).min(1).max(12), rows: z.array(z.array(cell).min(1).max(12)).min(1).max(50) })
    .refine((s) => s.rows.every((r) => r.length === s.head.length), 'every row needs as many cells as the head')
    .optional(),
  notes: z.array(text(3000)).max(40).default([]),
}); // biome-ignore format: long lines
/** What a person writes: a word we don't know is probably a slip, so it is refused. */
export const frontPage = page(z.strictObject);
/** What we wrote ourselves: a newer version of the program may have added a field, and going back to this one must not take the site down. */
export const keptFrontPage = page(z.looseObject as unknown as Shape);
export type FrontPage = z.infer<typeof frontPage>;
/** The Worker reads and checks all pages at once, once a minute, and on the free plan it has 10 ms for a request. */
export const FRONT_MAX = 200_000;
/** All pages of one address, by path, each with its number at AXP. */
export const keptFrontPages = z
  .record(publicPath, keptFrontPage.extend({ id: z.uuid() }))
  .refine((p) => Object.keys(p).length <= 50, 'at most 50 pages')
  .refine(
    (p) => !Object.hasOwn(p, '/robots.txt') && !Object.hasOwn(p, '/sitemap.xml'),
    'robots.txt and sitemap.xml are made by the program',
  );
export type FrontPages = z.infer<typeof keptFrontPages>;
