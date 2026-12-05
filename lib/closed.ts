import type { HistoryItem } from './agents/types.ts';

export const LIMIT = 100;
export const TTL_MS = 15_000;

export interface Provider {
  id: string;
  history: (folder: string) => HistoryItem[];
  newest?: (folder: string, sid: string) => string;
}

export interface ClosedItem {
  sid: string;
  agent: string;
  folder: string;
  title: string;
  first: string;
  mtime: number;
}

export interface ScannedItem extends ClosedItem {
  members: string[];
}

interface Chain {
  item: ClosedItem;
  members: Set<string>;
  oldest: number;
}

export function scan(folders: string[], providers: Provider[]): ScannedItem[] {
  const chains = new Map<string, Chain>();
  for (const folder of folders) {
    for (const p of providers) {
      let items: HistoryItem[];
      try {
        items = p.history(folder);
      } catch {
        continue;
      }
      for (const h of items) {
        if (!h.sid) continue;
        let head = h.sid;
        try {
          const newest = p.newest?.(folder, h.sid) ?? '';
          if (newest !== '') head = newest;
        } catch {}
        const key = `${p.id}\u0000${head}`;
        const seen = chains.get(key);
        if (!seen) {
          chains.set(key, {
            item: { sid: head, agent: p.id, folder, title: h.title, first: h.first, mtime: h.mtime },
            members: new Set([h.sid, head]),
            oldest: h.mtime,
          });
          continue;
        }
        seen.members.add(h.sid);
        if (h.mtime > seen.item.mtime) {
          seen.item.mtime = h.mtime;
          seen.item.folder = folder;
        }
        if (h.mtime < seen.oldest) {
          seen.oldest = h.mtime;
          if (h.first) seen.item.first = h.first;
          if (h.title) seen.item.title = h.title;
        } else if (!seen.item.title && h.title) {
          seen.item.title = h.title;
        }
      }
    }
  }
  return [...chains.values()].map((c) => ({ ...c.item, members: [...c.members] })).sort((a, b) => b.mtime - a.mtime);
}

export function withoutOpen(items: ScannedItem[], open: Set<string>, limit: number = LIMIT): ClosedItem[] {
  return items
    .filter((c) => !c.members.some((sid) => open.has(sid)))
    .slice(0, limit)
    .map((c) => ({ sid: c.sid, agent: c.agent, folder: c.folder, title: c.title, first: c.first, mtime: c.mtime }));
}

export function closedList(input: {
  folders: string[];
  providers: Provider[];
  open: Set<string>;
  limit?: number;
}): ClosedItem[] {
  return withoutOpen(scan(input.folders, input.providers), input.open, input.limit);
}

export function cachedScan(
  load: () => ScannedItem[],
  { ttlMs = TTL_MS, now = Date.now, key = () => '' }: { ttlMs?: number; now?: () => number; key?: () => string } = {},
): () => ScannedItem[] {
  let kept: { at: number; key: string; items: ScannedItem[] } | null = null;
  return () => {
    const t = now();
    const k = key();
    if (kept === null || t - kept.at >= ttlMs || kept.key !== k) kept = { at: t, key: k, items: load() };
    return kept.items;
  };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function mayRead({ host, viaRemote }: { host: string | undefined; viaRemote: boolean }): boolean {
  if (viaRemote || host === undefined || host === '') return true;
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : (host.split(':')[0] ?? '');
  return LOOPBACK.has(name.toLowerCase());
}
