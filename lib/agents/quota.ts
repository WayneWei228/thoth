import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { LimitHit } from './limits.ts';
import { readWindows, type QuotaReport, type QuotaStatus, type QuotaWindow } from './report.ts';

export const UNKNOWN_RESET_MS = 60 * 60_000;
export const READING_MAX_AGE_MS = 8 * 86_400_000;
export const MAX_RESET_MS = 8 * 86_400_000;
export const HELPER_COOLDOWN_MS = 300_000;
const CLOCK_SLACK_MS = 60_000;

const believed = (at: number, resetsAt: number | null): boolean =>
  resetsAt !== null && resetsAt * 1000 <= at + MAX_RESET_MS;

export interface QuotaEntry {
  status: QuotaStatus;
  remaining_percent: number | null;
  resets_at: number | null;
  source: 'probe' | 'statusline' | 'limit';
  at: number;
  windows?: QuotaWindow[];
}

export interface ProbeReading {
  status: QuotaStatus;
  remaining_percent: number | null;
  resets_at: number | null;
  windows?: QuotaWindow[];
}

export function readingOf(s: {
  status: QuotaStatus;
  remaining_percent: number | null;
  resets_at: number | null;
  windows: QuotaWindow[];
}): ProbeReading {
  const wide = s.windows.filter((w) => w.scope === undefined);
  const tight = wide.find((w) => w.remaining_percent === s.remaining_percent);
  const resets = s.status === 'available' ? (tight?.resets_at ?? null) : s.resets_at;
  return {
    status: s.status,
    remaining_percent: s.remaining_percent,
    resets_at: resets,
    ...(s.windows.length ? { windows: s.windows.slice(0, 8) } : {}),
  };
}

const UNKNOWN: QuotaReport = { status: 'unknown', remaining_percent: null, resets_at: null, source: '' };

const limitUntil = (e: QuotaEntry): number => (e.resets_at !== null ? e.resets_at * 1000 : e.at + UNKNOWN_RESET_MS);

function current(e: QuotaEntry | undefined, now: number): QuotaReport {
  if (!e) return { ...UNKNOWN };
  if (e.source === 'limit')
    return now < limitUntil(e)
      ? { status: 'exhausted', remaining_percent: 0, resets_at: e.resets_at, source: 'limit' }
      : { ...UNKNOWN };
  if (e.status === 'unknown' || now - e.at > READING_MAX_AGE_MS) return { ...UNKNOWN };
  if (e.resets_at !== null && e.resets_at * 1000 <= now) return { ...UNKNOWN };
  if (e.status === 'exhausted' && !believed(e.at, e.resets_at) && now - e.at > UNKNOWN_RESET_MS) return { ...UNKNOWN };
  return {
    status: e.status,
    remaining_percent: e.remaining_percent,
    resets_at: e.resets_at,
    source: e.source,
    observed_at: Math.floor(e.at / 1000),
    ...(e.windows !== undefined && e.windows.length > 0 ? { windows: e.windows } : {}),
  };
}

const activeLimit = (e: QuotaEntry | undefined, now: number): e is QuotaEntry =>
  e !== undefined && e.source === 'limit' && now < limitUntil(e);

function withProbe(
  old: QuotaEntry | undefined,
  p: ProbeReading,
  now: number,
  source: 'probe' | 'statusline',
): QuotaEntry | undefined {
  if (activeLimit(old, now)) return old;
  if (p.status === 'unknown') return undefined;
  return {
    status: p.status,
    remaining_percent: p.remaining_percent,
    resets_at: p.resets_at,
    source,
    at: now,
    ...(p.windows !== undefined && p.windows.length > 0 ? { windows: p.windows } : {}),
  };
}

function withLimit(old: QuotaEntry | undefined, hit: LimitHit, now: number): QuotaEntry | undefined {
  const e: QuotaEntry = {
    status: 'exhausted',
    remaining_percent: 0,
    resets_at: believed(hit.at, hit.resetsAt) ? hit.resetsAt : null,
    source: 'limit',
    at: hit.at,
  };
  if (now >= limitUntil(e)) return old;
  if (activeLimit(old, now) && limitUntil(old) >= limitUntil(e)) return old;
  return e;
}

const STATUSES: readonly string[] = ['available', 'exhausted', 'unknown'];
const ID = /^[a-z][\da-z_-]{0,23}$/;
const numOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v));

function readEntry(v: unknown): QuotaEntry | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const { status, remaining_percent, resets_at, source, at } = o;
  if (typeof status !== 'string' || !STATUSES.includes(status)) return undefined;
  if (source !== 'probe' && source !== 'statusline' && source !== 'limit') return undefined;
  if (!numOrNull(remaining_percent) || !numOrNull(resets_at)) return undefined;
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined;
  const windows = readWindows(o['windows']);
  return {
    status: status as QuotaStatus,
    remaining_percent,
    resets_at,
    source,
    at,
    ...(windows.length ? { windows } : {}),
  };
}

export class QuotaStore {
  private readonly entries = new Map<string, QuotaEntry>();
  private readonly file: string;
  private readonly okAt = new Map<string, number>();

  constructor(home: string, now: number) {
    this.file = path.join(home, 'quota.json');
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return;
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return;
    for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
      const e = readEntry(v);
      if (!ID.test(id) || !e) continue;
      if (e.at > now + CLOCK_SLACK_MS) continue;
      if (e.source === 'limit' && e.resets_at !== null && !believed(e.at, e.resets_at)) continue;
      this.entries.set(id, e);
    }
  }

  report(id: string, now: number): QuotaReport {
    return current(this.entries.get(id), now);
  }

  recordProbe(id: string, p: ProbeReading, now: number, source: 'probe' | 'statusline' = 'probe'): void {
    this.put(id, withProbe(this.entries.get(id), p, now, source), now);
  }

  recordLimit(id: string, hit: LimitHit, now: number): void {
    if (this.liftedBefore(id, hit.at)) return;
    this.put(id, withLimit(this.entries.get(id), hit, now), now);
  }

  private liftedBefore(id: string, hitAt: number): boolean {
    const ok = this.okAt.get(id);
    return ok !== undefined && hitAt <= ok;
  }

  recordOk(id: string, at: number, turnStart?: number): void {
    if (!ID.test(id)) return;
    this.okAt.set(id, Math.max(at, this.okAt.get(id) ?? 0));
    const e = this.entries.get(id);
    if (!e) return;
    const lifted =
      (e.source === 'limit' && e.at <= at) ||
      (e.source !== 'limit' && e.status === 'exhausted' && turnStart !== undefined && e.at < turnStart);
    if (lifted) this.put(id, undefined, at);
  }

  mergeCooldowns(cooldowns: Record<string, number>, now: number): void {
    let changed = false;
    for (const [id, until] of Object.entries(cooldowns)) {
      if (!ID.test(id)) continue;
      if (until * 1000 > now + HELPER_COOLDOWN_MS + CLOCK_SLACK_MS) continue;
      const at = Math.min(now, until * 1000 - HELPER_COOLDOWN_MS);
      if (this.liftedBefore(id, at)) continue;
      const old = this.entries.get(id);
      const e = withLimit(old, { at, resetsAt: until }, now);
      if (e !== old) changed = this.set(id, e) || changed;
    }
    if (changed) this.save(now);
  }

  private set(id: string, e: QuotaEntry | undefined): boolean {
    if (!ID.test(id) || this.entries.get(id) === e) return false;
    if (e) this.entries.set(id, e);
    else this.entries.delete(id);
    return true;
  }

  private put(id: string, e: QuotaEntry | undefined, now: number): void {
    if (this.set(id, e)) this.save(now);
  }

  private save(now: number): void {
    const out: Record<string, QuotaEntry> = {};
    for (const [id, e] of this.entries) if (current(e, now).status !== 'unknown') out[id] = e;
    const tmp = `${this.file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, this.file);
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
    }
  }
}
