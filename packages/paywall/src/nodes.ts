import { hasLanded, node } from '@axp/solana';

export type Look = (tx: string) => Promise<boolean | undefined>;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The publisher's Solana nodes: none, one or two. Two with the same name in their address count as one, because one operator could answer for both. */
export function nodesOf(...urls: (string | undefined)[]): Look[] {
  const byHost = new Map<string, string>();
  for (const url of urls) {
    if (!url) continue;
    const host = URL.canParse(url) ? new URL(url).host : url;
    if (!byHost.has(host)) byHost.set(host, url);
  }
  return [...byHost.values()].map((url) => {
    const rpc = node(url, { timeoutMs: 2_500 }); // a reader waits, and one that is silent must not hold up the other
    return (tx) => hasLanded(rpc, tx);
  });
}
/** What each one says now: landed, failed on chain, or nothing yet. One that doesn't answer says nothing. */
const ask = (nodes: Look[], tx: string, log: (error: unknown) => void) =>
  Promise.all(
    nodes.map((look) =>
      look(tx).catch((error) => {
        log(error);
        return undefined;
      }),
    ),
  );
/** After AXP said "paid": one of them is enough, unless another one saw the payment fail. */
export async function oneSaysLanded(nodes: Look[], tx: string, log: (error: unknown) => void = () => {}): Promise<boolean> {
  const said = await ask(nodes, tx, log);
  return said.includes(true) && !said.includes(false);
}
/**
 * Without AXP's word: both have to say it. Asked a few times a second, because the payment service answers "pending" when it has sent the payment and
 * Solana hasn't confirmed it yet. Who has said it isn't asked again: public nodes refuse whoever asks ten times in a few seconds. Each look counts against the 50 calls that Cloudflare allows for one request, so not more than 24.
 */
export async function bothSayLanded(nodes: Look[], tx: string, { every = 400, times = 12 } = {}): Promise<boolean> {
  if (nodes.length < 2) return false;
  let left = nodes;
  for (let i = 0; i < times; i++) {
    if (i) await wait(every);
    const said = await ask(left, tx, () => {});
    if (said.includes(false)) return false;
    left = left.filter((_, n) => said[n] !== true);
    if (!left.length) return true;
  }
  return false;
}
