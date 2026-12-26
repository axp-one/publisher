export class NodeError extends Error {
  readonly code: number | undefined;
  /** What a node says about a transaction, when it is one word: `AlreadyProcessed`. */
  readonly why: unknown;
  constructor(message: string, code?: number, why?: unknown) {
    super(message);
    this.code = code;
    this.why = why;
  }
}
export type Rpc = <T>(method: string, params?: unknown[]) => Promise<T>;

/** Reads a whole answer, but never more than `max` bytes of it. */
export async function readCapped(r: Response, max: number): Promise<Uint8Array> {
  if (Number(r.headers.get('content-length') ?? 0) > max) throw new Error('answer is too large');
  const parts: Uint8Array[] = [];
  let size = 0;
  if (r.body)
    for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.length;
      if (size > max) throw new Error('answer is too large'); // leaving the loop closes the stream
      parts.push(part);
    }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** One Solana node. Its address holds a secret key, so no error ever repeats it. */
export function node(url: string, { timeoutMs = 5_000, maxBytes = 20_000_000 } = {}): Rpc {
  return async <T>(method: string, params: unknown[] = []): Promise<T> => {
    let body: { result?: T; error?: { code?: number; message?: string; data?: { err?: unknown } | null } };
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (r.status !== 200) {
        await r.body?.cancel();
        throw new NodeError(`${method}: status ${r.status}`, r.status);
      }
      body = JSON.parse(new TextDecoder().decode(await readCapped(r, maxBytes)));
    } catch (error) {
      if (error instanceof NodeError) throw error;
      throw new NodeError(`${method}: ${(error as Error).name === 'TimeoutError' ? 'too slow' : 'no usable answer'}`);
    }
    if (body.error || body.result === undefined) throw new NodeError(`${method}: refused`, body.error?.code, body.error?.data?.err);
    return body.result;
  };
}
