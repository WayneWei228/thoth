import fs from 'node:fs';

export function rotation(gone: readonly string[], self: string, legacy: boolean): { rotate: boolean; phone: boolean } {
  const rotate = gone.some((n) => n !== self);
  return { rotate, phone: rotate && legacy };
}

export const legacyLink = (o: { peerToken: boolean; peerKey: boolean }): boolean => !o.peerToken && o.peerKey;

export function readApproved(file: string): string[] | undefined {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return Array.isArray(o)
      ? o.filter((x): x is string => typeof x === 'string' && /^[\w.-]{1,64}$/.test(x))
      : undefined;
  } catch {
    return undefined;
  }
}

export function writeApproved(file: string, names: readonly string[]): void {
  try {
    const tmp = `${file}.${String(process.pid)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(names) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {}
}

export function listKey(list: readonly unknown[]): string {
  const rows: string[] = [];
  for (const x of list) {
    if (typeof x !== 'object' || x === null) continue;
    const o = x as Record<string, unknown>;
    const name = typeof o['name'] === 'string' ? o['name'] : '';
    if (name === '') continue;
    const status = typeof o['status'] === 'string' && o['status'] !== '' ? o['status'] : 'approved';
    rows.push(`${name}\u0000${status}`);
  }
  return rows.sort().join('\n');
}

function approvedRecords(list: readonly unknown[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const o of rows(list)) if (o.id !== '' && o.status === 'approved') out.set(o.id, o.name === '' ? o.id : o.name);
  return out;
}

function revokedSeen(list: readonly unknown[], sinceMs: number): string[] {
  return rows(list)
    .filter((o) => o.id !== '' && o.status === 'revoked' && o.seen && o.decided * 1000 > sinceMs)
    .map((o) => (o.name === '' ? o.id : o.name));
}

interface Row {
  id: string;
  name: string;
  status: string;
  seen: boolean;
  decided: number;
}
function rows(list: readonly unknown[]): Row[] {
  const out: Row[] = [];
  for (const x of list) {
    if (typeof x !== 'object' || x === null) continue;
    const o = x as Record<string, unknown>;
    const id = typeof o['id'] === 'string' && /^[\w-]{1,64}$/.test(o['id']) ? o['id'] : '';
    const status = typeof o['status'] === 'string' && o['status'] !== '' ? o['status'] : 'approved';
    const name = typeof o['name'] === 'string' ? o['name'] : '';
    const decided = typeof o['decided'] === 'number' ? o['decided'] : 0;
    out.push({ id, name, status, seen: typeof o['last_seen'] === 'number' && o['last_seen'] > 0, decided });
  }
  return out;
}

export interface Follower {
  push: (list: readonly unknown[]) => void;
  rev: () => number;
  stop: () => void;
}

export function createFollower(o: {
  peerRound: () => void;
  listChanged: (rev: number) => void;
  onGone?: (names: string[]) => void;
  known?: readonly string[] | undefined;
  onApproved?: (ids: string[]) => void;
  self?: () => string;
  legacySince?: number;
  delayMs?: number;
  start?: number;
}): Follower {
  let key: string | null = null;
  let approved: Map<string, string> | null = o.known ? new Map(o.known.map((id) => [id, id])) : null;
  let first = true;
  let rev = o.start ?? Math.floor(Date.now() / 1000);
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  return {
    push(list) {
      if (stopped) return;
      const now = approvedRecords(list);
      const self = o.self?.() ?? '';
      const usable = self === '' || [...now.values()].includes(self);
      const was = approved;
      if (usable) {
        let gone: string[] = [];
        if (was) gone = [...was].filter(([id]) => !now.has(id)).map(([, name]) => name);
        else if (first && (o.legacySince ?? 0) > 0) gone = revokedSeen(list, o.legacySince ?? 0);
        if (gone.length > 0) o.onGone?.(gone.sort());
        approved = now;
        if (!was || was.size !== now.size || [...now.keys()].some((id) => !was.has(id)))
          o.onApproved?.([...now.keys()].sort());
        first = false;
      }
      const k = listKey(list);
      if (k !== key) {
        key = k;
        rev++;
        o.listChanged(rev);
      }
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (!stopped) o.peerRound();
      }, o.delayMs ?? 500);
      timer.unref();
    },
    rev: () => rev,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
