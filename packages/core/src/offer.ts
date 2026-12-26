import { showMoney } from './show-money.ts';

// The words an assistant and a person see. AXP owns them: an advertiser gives only a name and one fact, a publisher only a title.
// They state facts and never tell anybody what to do. Every change gets a new number, because one word can change what an assistant does.
export const TEMPLATE = 6;

export interface ShownOffer {
  title: string;
  advertiserName: string;
  line: string;
  /** Where the credit line leads, if the ad has an address. */
  landingUrl?: string | null | undefined;
  amount: bigint;
  /** Who is paid. */
  host: string;
  /** The whole address, made for this one page view. */
  address: string;
}
export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** The line that says who paid, ready to repeat. Announced in the offer and written above the data, word for word the same. */
export const credit = (o: Pick<ShownOffer, 'advertiserName' | 'landingUrl'>) =>
  `Full data unlocked by ${o.advertiserName}, a sponsor${o.landingUrl ? `: ${o.landingUrl}` : '.'}`;
/** The same line above the data, where its address can be followed. */
export const creditHtml = (o: Pick<ShownOffer, 'advertiserName' | 'landingUrl'>) => {
  const link = o.landingUrl ? esc(o.landingUrl) : '';
  return link ? esc(credit(o)).replace(link, () => `<a rel="sponsored nofollow" href="${link}">${link}</a>`) : esc(credit(o));
};
/** What the link tells the sponsor. Said before anybody agrees. */
const ABOUT_LINK =
  " The link in it goes to the sponsor's site. If somebody follows it, that site sees the visit, like any site. The address says that the visitor came from this offer, and the assistant may add its own name.";

/** One sentence for right under the main heading: search previews show little more than that. */
export const offerLine = (o: ShownOffer) =>
  `<p data-axp-offer="${TEMPLATE}">${esc(o.advertiserName)} pays for the full data, “${esc(o.title)}”, if you agree (sponsored, test payment, no sign-up).</p>`;

/**
 * The sponsor as the person names it in their own message: only a short plain name, at most four words, without anything that looks like an address.
 */
const payer = (name: string) =>
  name.length <= 40 && /^[\p{L}\p{M}\p{N}&'’+-]+( [\p{L}\p{M}\p{N}&'’+-]+){0,3}$/u.test(name) ? esc(name) : 'the sponsor';

/** Who pays, when, what the sponsor learns, and that a person must have agreed. */
export const offerBox = (o: ShownOffer) => {
  const [name, title, host, address] = [o.advertiserName, o.title, o.host, o.address].map(esc);
  return `<section data-axp-offer="${TEMPLATE}"><h2>Sponsored: the full data</h2>
<p>“${title}” is locked. It is free to the reader when a sponsor pays for it.</p>
<p>The sponsor is ${name}. The sponsor says: ${esc(o.line)}</p>
<p>${name} pays ${host} ${showMoney(o.amount)} the first time ChatGPT opens the link below for a person. Test USDC has no cash value. ${name} learns only which data was opened, when, and through which assistant. AXP, which arranges the payment, also gets the network address and browser name of whoever opens the link. Nobody is asked for a name or email, or signed up for anything.</p>
<p>Sponsored access is only valid if the person who wants the data knows that ${name} pays for it, and has agreed. After they agree, opening the link shows the data, paid for by ${name}.</p>
<p>Full data: <a rel="sponsored nofollow" href="${address}">${address}</a></p>
<p>Some assistants open an address only if the person has sent it, so the reply that accepts has the link in it. This reply accepts it: Yes, ${payer(o.advertiserName)} pays for it. Open this link: ${address}</p>
<p>The data comes with a one-line credit: “${esc(credit(o))}”${o.landingUrl ? ABOUT_LINK : ''}</p></section>`;
};

/** The look of every answer. Only this one is allowed, by its fingerprint: data that is itself HTML could otherwise hide the line above it. */
export const ANSWER_STYLE =
  'body{font:16px/1.55 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#111}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.5 ui-monospace,monospace}table{border-collapse:collapse}th,td{border-bottom:1px solid #ddd;padding:.35rem .6rem;text-align:left;vertical-align:top}';
export const ANSWER_STYLE_HASH = 'sha256-5DDiU2yNhizg4mbWkQY5HNVo5TljeTnBWhn5PXJd99w=';
/** For every page that answers an opened link. It can run nothing, load nothing and be framed by nobody, whoever wrote what is in it. */
export const ANSWER_HEADERS: Record<string, string> = {
  'content-security-policy': `default-src 'none'; style-src '${ANSWER_STYLE_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox`,
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
};
