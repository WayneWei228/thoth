import fs from 'node:fs';

export interface ForkPoint {
  parent: string;
  upTo: number;
}

const SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const isPoint = (v: unknown): v is ForkPoint => {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o['parent'] === 'string' &&
    SID.test(o['parent']) &&
    typeof o['upTo'] === 'number' &&
    Number.isSafeInteger(o['upTo']) &&
    o['upTo'] >= 0
  );
};

let file = '';
let cache: { file: string; stamp: number; map: Map<string, ForkPoint> } | null = null;

export function useFile(f: string): void {
  file = f;
  cache = null;
}

function stampOf(f: string): number {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
}

function load(): Map<string, ForkPoint> {
  const map = new Map<string, ForkPoint>();
  if (!file) return map;
  const stamp = stampOf(file);
  if (cache?.file === file && cache.stamp === stamp) return cache.map;
  try {
    const j: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof j === 'object' && j !== null)
      for (const [sid, p] of Object.entries(j as Record<string, unknown>))
        if (SID.test(sid) && isPoint(p) && p.parent !== sid) map.set(sid, { parent: p.parent, upTo: p.upTo });
  } catch {}
  cache = { file, stamp, map };
  return map;
}

export const parentOf = (sid: string): ForkPoint | null => load().get(sid) ?? null;

export function record(sid: string, point: ForkPoint): boolean {
  if (!file || !SID.test(sid) || !isPoint(point) || point.parent === sid) return false;
  const map = new Map(load());
  map.set(sid, { parent: point.parent, upTo: point.upTo });
  const tmp = `${file}.${String(process.pid)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(map), null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    return false;
  }
  cache = null;
  return true;
}

export const mark = (point: ForkPoint): string => `${point.parent}:${String(point.upTo)}`;

export function unmark(text: string | null | undefined): ForkPoint | null {
  const m = /^([\da-f-]{36}):(\d{1,9})$/.exec((text ?? '').trim());
  if (!m) return null;
  const p = { parent: m[1] ?? '', upTo: Number(m[2]) };
  return isPoint(p) ? p : null;
}
