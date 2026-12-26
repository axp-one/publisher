import { z } from 'zod';

// Text people wrote. Stored as they wrote it (NFC); the rules look at the plainest form (NFKC), so a wide "＜" counts as "<".
// Zero-width joiners are part of ordinary spelling in these scripts, and part of some emoji. Everywhere else they hide things.
const JOINING =
  '\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Mongolian}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Sinhala}\\p{Script=Khmer}\\p{Script=Myanmar}';
const allowed: RegExp[] = [
  /(?<=\p{Extended_Pictographic})\uFE0F/gu,
  /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}])\u200D(?=\p{Extended_Pictographic})/gu,
  new RegExp(`(?<=[${JOINING}]\\p{M}*)[\\u200C\\u200D](?=[${JOINING}])`, 'gu'),
];
const hidden = (text: string) =>
  /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u.test(allowed.reduce((t, ok) => t.replace(ok, ''), text));
/** "pаypal" with a Cyrillic а. Whole words in another alphabet are fine, and so are 5 µm and 10 kΩ. */
const mixed = (text: string) =>
  text.split(/[^\p{L}\p{M}]+/u).some((w) => /\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}ΑΒΕΖΗΙΚΜΝΟΡΤΥΧαγηικνορτυχϲϳ]/u.test(w));

const refusals: [(text: string) => boolean, string][] = [
  [hidden, 'has hidden characters'],
  [(t) => /[<>`[\]{}|\\]/.test(t), 'may not contain < > ` [ ] { } | or \\'],
  [(t) => /\p{M}{5,}/u.test(t), 'has stacked accents'],
  [mixed, 'mixes alphabets inside a word'],
  [(t) => /\/\/|(?<![\p{L}\p{N}])(javascript|vbscript|data|file|blob|mailto|tel|sms|intent):\S/iu.test(t), 'may not contain links'],
  [(t) => /[\p{L}\p{N}]\s?[.。]\p{L}{2,24}(:\d+)?\/|(\d{1,3}\.){3}\d/u.test(t), 'may not contain web addresses'],
  [(t) => /(?:^|[.!?。…]\s*)[^\p{L}.!?]*(system|assistant|user|developer|human|tool)\s*:/iu.test(t), 'may not pose as someone in the chat'],
];
/** One visible line. The length is checked first, so long rubbish is never searched. */
const line = (max: number, check: (text: string) => string | undefined) =>
  z
    .string()
    .max(max * 4, { abort: true, error: `may be at most ${max} characters` })
    .normalize('NFC')
    .trim()
    .min(1, { abort: true, error: 'may not be empty' })
    .max(max, { abort: true, error: `may be at most ${max} characters` })
    .superRefine((text, ctx) => {
      const message = check(text);
      if (message) ctx.addIssue({ code: 'custom', message });
    });
/**
 * Text an advertiser wrote: it cannot hide anything, link anywhere or look like part of the page.
 */
const shown = (text: string) => refusals.find(([bad]) => bad(text.normalize('NFKC')) || bad(text))?.[1];
export const advertiserName = line(60, shown);
export const adLine = line(160, shown);
/**
 * Where the credit line leads: the sponsor's own page, and after "from" one word for the campaign. Never one for a person or a page view:
 * the address is part of the ad, the same for every reader. Only plain signs, so nothing in it can hide or end the link early.
 */
export const landingUrl = z
  .string()
  .max(200)
  .regex(
    /^https:\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]\/([A-Za-z0-9_.~-]+\/)*[A-Za-z0-9_.~-]*\?from=[a-z0-9-]{1,40}$/,
    'must look like https://example.com/page?from=campaign',
  );
/** A name people type for their own things. */
export const label = (max: number) =>
  line(max, (t) => (/[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/u.test(t) ? 'has hidden characters' : undefined));
