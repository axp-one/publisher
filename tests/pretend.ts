// A pretend AXP, a pretend payment service and two pretend Solana nodes, on this computer. The publisher's program itself is the real one, in Cloudflare's
// own local runtime. The real AXP is more than this.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import {
  dataAnswer,
  disclosure,
  type Message,
  NETWORK,
  oneKey,
  PAYMENT_TYPE,
  paidUrl,
  readLink,
  sha256,
  shell,
  sign,
  TEST_USDC,
  verify,
} from '@axp/core';
import { type Address, base58, readPayment } from '@axp/solana';
import * as K from '@solana/kit';
import { createTestHarness } from 'wrangler';
import { address } from './fixtures.ts';
import { makeKeys } from './keys.ts';
import { signedPayment, type Terms } from './sponsor.ts';

export const DATA = 'region,price\nHuila,4.10\nSidama,5.25\nYirgacheffe,6.40\n';
export const PATH = '/coffee-prices';
export const CHATGPT = { 'user-agent': 'Mozilla/5.0 (compatible; ChatGPT-User/1.0)' };
const PRICE = 10_000n; // 0.01 test USDC
const OFFER = 'abcdef123456';
const SPONSOR = 'Acme';
const now = () => Math.floor(Date.now() / 1000);
// Cloudflare's local tool would ask Cloudflare where this computer is, and tell it how the tool is used.
process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';
process.env.WRANGLER_SEND_METRICS = 'false';

/** What a test may let go wrong. */
export interface Trouble {
  /** The payment service refuses the payment when it checks it. */
  refuses?: boolean;
  /** It has sent the payment but doesn't wait for Solana. */
  pending?: boolean;
  /** What each Solana node says about every payment. Left out: what really happened. */
  nodes?: [boolean | undefined, boolean | undefined];
  /** A payment on other terms than the publisher's price. */
  terms?: Partial<Terms>;
  /** Changes the finished payment. */
  wire?: (wire: string) => string;
}
const listen = (server: Server) =>
  new Promise<string>((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const bodyOf = async (req: IncomingMessage) => {
  let body = '';
  for await (const part of req) body += part;
  return body;
};

export async function pretend() {
  const keys = await makeKeys();
  const [siteId, pageId, payTo] = [randomUUID(), randomUUID(), address()];
  const linkKey = randomBytes(32);
  const contentHash = await sha256(DATA);
  const trouble: { now: Trouble } = { now: {} };

  // ───── the payment service: it checks a payment, signs it as the one who pays the network fee, and sends it ─────
  const [service, sponsorKey] = await Promise.all([K.generateKeyPair(), K.generateKeyPair()]);
  const [feePayer, payKey] = await Promise.all([service, sponsorKey].map((k) => K.getAddressFromPublicKey(k.publicKey)));
  const landed = new Set<string>();
  const heard: string[] = [];
  const numberOf = async (wire: string) =>
    base58(await K.signBytes(service.privateKey, K.getTransactionDecoder().decode(K.getBase64Encoder().encode(wire)).messageBytes));
  const payments = createServer(async (req, res) => {
    const body = await bodyOf(req);
    heard.push(req.url ?? '');
    const say = (x: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(x));
    if (req.url === '/supported')
      return say({
        kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK, extra: { feePayer, features: { smartWalletSupported: true } } }],
      });
    if (req.url === '/verify') return say({ isValid: !trouble.now.refuses });
    const transaction = await numberOf(JSON.parse(body).paymentPayload.payload.transaction);
    landed.add(transaction);
    say(
      trouble.now.pending
        ? { success: false, errorReason: 'settlement_pending', transaction }
        : { success: true, transaction, network: NETWORK },
    );
  });
  const node = (n: 0 | 1) =>
    createServer(async (req, res) => {
      const [[tx]] = JSON.parse(await bodyOf(req)).params as [[string]];
      const says = trouble.now.nodes ? trouble.now.nodes[n] : landed.has(tx) || undefined;
      const value = [
        says === undefined ? null : { err: says ? null : { InstructionError: [2, 'Custom'] }, slot: 5, confirmationStatus: 'confirmed' },
      ];
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value } }));
    });

  // ───── AXP: one payment for each link, and afterwards the same data to whoever comes back with it ─────
  let site = '';
  let receiptKey = '';
  const opens = new Map<string, { openId: string; token: string }>();
  const about = { siteId, resourceId: pageId, offerId: OFFER };
  const askFor = async (openId: string, act: object, by = keys.gateway) =>
    sign('ask', { v: 1, ...about, openId, iat: now(), exp: now() + 60, ...act } as Message<'ask'>, by);
  const place = (openId: string) => paidUrl(new URL(site).host, { ...about, openId });
  const make = async (q: { payTo: string; amount: string; extra: { memo: string } }) => {
    const wire = await signedPayment(
      {
        multisig: address() as Address, spendingLimit: address() as Address, payKey: payKey as Address, payTo: q.payTo as Address, mint: TEST_USDC as Address,
        amount: BigInt(q.amount), memo: q.extra.memo, feePayer: feePayer as Address, blockhash: address(), units: 90_000, ...trouble.now.terms,
      },
      sponsorKey.privateKey,
    ); // biome-ignore format: one payment
    return { wire: trouble.now.wire?.(wire) ?? wire, hash: (await readPayment(wire)).hash };
  };
  const collect = (o: { openId: string; token: string }) => fetch(place(o.openId), { headers: { 'x-axp-access': o.token } });
  const receipt = 'https://axp.example/receipt';
  const names = { title: 'Coffee prices by region', advertiserName: SPONSOR, landingUrl: null };
  const told: string[] = [];
  const axp = createServer(async (req, res) => {
    const page = (p: { body: string | Uint8Array; type: string }) => void res.writeHead(200, { 'content-type': p.type }).end(p.body);
    try {
      const jws = await bodyOf(req);
      told.push(jws);
      if (req.url !== '/v1/visit') return void res.writeHead(404).end();
      const visit = await verify('visit', jws, oneKey('receipts', 'visit', receiptKey), { siteId });
      const link = await readLink(linkKey, visit.offerId, visit.link);
      if (!link) return page(shell('Not a real link', '<p>Nobody paid for anything.</p>'));
      const had = opens.get(link.random);
      const said = disclosure({ advertiserName: SPONSOR, amountAtomic: String(PRICE), host: new URL(site).host });
      if (had) {
        const r = await collect(had);
        if (r.status !== 200) return page(shell('The payment is being confirmed', '<p>Nobody will be charged twice.</p>'));
        return page(dataAnswer(names, { body: new Uint8Array(await r.arrayBuffer()), type: 'text/csv', disclosure: said }, receipt));
      }
      const price = req.headers['x-axp-price'] as string | undefined;
      if (!price) return page(shell('For assistants', '<p>A sponsor pays only when an assistant opens this link. Nobody paid.</p>'));
      const p = await verify('price', price, oneKey('receipts', 'price', receiptKey), { siteId, visit: await sha256(jws) });
      const open = { openId: p.openId, token: randomBytes(32).toString('hex') };
      opens.set(link.random, open);
      const { wire, hash } = await make(p.quote);
      const ask = await askFor(p.openId, { act: 'pay', paymentHash: hash, accessHash: await sha256(open.token) });
      page({ type: PAYMENT_TYPE, body: JSON.stringify({ openId: p.openId, ask, wire, ...names, disclosure: said, receipt }) });
    } catch (error) {
      res.writeHead(500).end((error as Error).message);
    }
  });

  // ───── the publisher's own program ─────
  const servers = [axp, payments, node(0), node(1)];
  const [axpUrl, payUrl, node1, node2] = (await Promise.all(servers.map(listen))) as [string, string, string, string];
  const workers = (more: Record<string, string> = {}) => ({
    workers: [
      {
        configPath: join(import.meta.dirname, '../packages/paywall/wrangler.jsonc'),
        vars: {
          AXP_ROOT_KEY: keys.root.x, SITE_ID: siteId, PAY_TO: payTo, LOWEST_PRICE: String(PRICE), FACILITATOR_URL: payUrl, AXP_URL: axpUrl, ORIGIN: '',
          OWN_ADDRESS: 'data.example.com', SOLANA_NODE: node1, SOLANA_NODE_2: node2, ...more,
        },
      },
    ],
  }); // biome-ignore format: one Worker
  const worker = createTestHarness(workers());
  site = (await worker.listen()).url.origin;
  interface Kv {
    put(key: string, value: string, o?: object): Promise<void>;
  }
  const kv = (await worker.getWorker<{ DATA: Kv }>('axp-paywall').getEnv()).DATA;
  await kv.put(contentHash, DATA, { metadata: { type: 'text/csv' } });
  await kv.put('pages', JSON.stringify({ word: 'any', pages: { [pageId]: contentHash } }));
  const free = {
    id: pageId, title: names.title, from: { name: 'Example Coffee Data', url: 'https://www.example.com/' }, text: ['What green coffee costs, by region.'],
    sample: { caption: 'One of three rows', head: ['Region', 'Price'], rows: [['Huila', '4.10']] }, notes: ['US dollars for a pound. Made-up numbers.'],
  }; // biome-ignore format: one page
  await kv.put('front', JSON.stringify({ [PATH]: free }));
  receiptKey = ((await (await fetch(`${site}/.axp/key`)).json()) as { receiptKey: string }).receiptKey;

  let version = 0;
  /** AXP's news for the site: which pages are for sale and which offer stands there. */
  const news = async (o: { priceAtomic?: string } = {}) => {
    version++;
    const priceAtomic = o.priceAtomic ?? String(PRICE);
    const config = await sign('config', { v: 1, siteId, version, expiresAt: now() + 3600, resources: [{ resourceId: pageId, publicPath: PATH, title: names.title, contentHash, priceAtomic, sponsored: true }] }, keys.site);
    const offers = await sign('offers', { v: 1, siteId, version, issuedAt: now(), items: [{ offerId: OFFER, resourceId: pageId, priceAtomic, asset: TEST_USDC, network: NETWORK, advertiserName: SPONSOR, line: 'Acme roasts coffee in Ghent.', linkKey: linkKey.toString('base64url'), showUntil: now() + 900, honourUntil: now() + 1800, templateVersion: 6 }] }, keys.site);
    return fetch(`${site}/.axp/update`, { method: 'POST', body: JSON.stringify({ keys: keys.jws, config, offers }) });
  }; // biome-ignore format: two messages
  await news();

  const get = async (url: string, headers: Record<string, string> = {}) => {
    const r = await fetch(url, { headers });
    return { status: r.status, text: await r.text() };
  };
  return {
    get site() {
      return site;
    },
    siteId, payTo, contentHash, keys, trouble, news, get, askFor, make, place, collect, opens, told, numberOf,
    receiptKey: () => receiptKey,
    /** The publisher changes settings and installs the same program again. The storage stays. */
    settings: async (more: Record<string, string>) => {
      await worker.update(workers(more));
      site = (await worker.listen()).url.origin;
    },
    /** How often the payment service was asked to send a payment. */
    sent: () => heard.filter((x) => x === '/settle').length,
    /** The link in the free page, new for each view. */
    link: async () => /href="([^"]+\/\.axp\/o\/[^"]+)"/.exec((await get(`${site}${PATH}`)).text)?.[1] as string,
    /** What AXP has about a link after it was opened. */
    openOf: (link: string) => opens.get((link.split('/').at(-1) as string).slice(0, 10)) as { openId: string; token: string },
    stop: async () => {
      await worker.close();
      for (const s of servers) {
        s.closeAllConnections();
        s.close();
      }
    },
  }; // biome-ignore format: one world
}
