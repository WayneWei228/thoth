import { REQUEST_ID } from './remote_new.ts';

export const validId = (s: unknown): s is string => typeof s === 'string' && REQUEST_ID.test(s);

export const OTHER_REQUEST = 'This request id was used for another request';

export interface Once<T> {
  run: (key: string, fn: () => Promise<T>, what?: string) => Promise<T>;
  size: () => number;
}

export function createOnce<T>(opts: { ttlMs: number; max: number; now?: () => number }): Once<T> {
  const now = opts.now ?? Date.now;
  const kept = new Map<string, { at: number; what: string; result: Promise<T> }>();
  const prune = () => {
    const t = now();
    for (const [k, v] of kept) if (t - v.at > opts.ttlMs) kept.delete(k);
    while (kept.size > opts.max) {
      const oldest = kept.keys().next().value;
      if (oldest === undefined) break;
      kept.delete(oldest);
    }
  };
  return {
    run(key, fn, what = '') {
      prune();
      const k = kept.get(key);
      if (k) return k.what === what ? k.result : Promise.reject(new Error(OTHER_REQUEST));
      const result = fn();
      const entry = { at: now(), what, result };
      kept.set(key, entry);
      prune();
      result.catch(() => {
        if (kept.get(key) === entry) kept.delete(key);
      });
      return result;
    },
    size: () => kept.size,
  };
}

const content = (args: Record<string, unknown>, fields: readonly string[]): string =>
  JSON.stringify(fields.map((k) => args[k] ?? null));

export function newRequest<T>(
  once: Once<T>,
  args: Record<string, unknown>,
  start: (args: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  const rid = args['requestId'];
  return validId(rid)
    ? once.run(rid, () => start(args), content(args, ['folder', 'agent', 'sid', 'name', 'mcp', 'text']))
    : start(args);
}

export function queueRequest<T>(
  once: Once<T>,
  args: Record<string, unknown>,
  deliver: (args: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  const rid = args['requestId'];
  if (!validId(rid)) return deliver(args);
  return once.run(
    `${typeof args['id'] === 'string' ? args['id'] : ''} ${rid}`,
    () => deliver(args),
    content(args, ['text', 'attachments']),
  );
}

export function newReply(result: unknown): Record<string, unknown> {
  const o = result !== null && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  return { ...o, queueOnce: true };
}
