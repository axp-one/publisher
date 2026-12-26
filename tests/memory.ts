import type { Store } from '@axp/core';

export const memory = (from?: Map<string, unknown>): Store & { data: Map<string, unknown> } => {
  const data = new Map<string, unknown>(from);
  return { data, get: <T>(k: string) => structuredClone(data.get(k)) as T | undefined, put: (k, x) => void data.set(k, structuredClone(x)), delete: (k) => data.delete(k) };
}; // biome-ignore format: a small store
export const why = (p: Promise<unknown>) => p.then(() => 'accepted', (e: Error) => e.message); // biome-ignore format: one line
