import * as Agents from './index.ts';
import type { Detection } from './types.ts';
export type QuotaStatus = 'available' | 'exhausted' | 'unknown';
export interface QuotaWindow {
  name: string;
  remaining_percent: number;
  resets_at: number | null;
  scope?: string;
}
export interface QuotaReport {
  status: QuotaStatus;
  remaining_percent: number | null;
  resets_at: number | null;
  source: string;
  windows?: QuotaWindow[];
  observed_at?: number;
}
export const READING_FRESH_MS = 10 * 60_000;
export interface AgentReport {
  id: string;
  installed: boolean;
  logged_in: boolean | null;
  plan: string;
  account: string;
  quota?: QuotaReport;
}

export const MAX_AGENTS = 16;
export const MAX_WINDOWS = 8;
const WINDOW = /^[a-z\d_]{1,48}$/;

export function readWindows(raw: unknown): QuotaWindow[] {
  if (!Array.isArray(raw)) return [];
  const out: QuotaWindow[] = [];
  for (const item of raw as unknown[]) {
    if (out.length >= MAX_WINDOWS) break;
    if (typeof item !== 'object' || item === null) continue;
    const w = item as Record<string, unknown>;
    const left = num(w['remaining_percent'], 0, 100);
    if (typeof w['name'] !== 'string' || !WINDOW.test(w['name']) || left === null) continue;
    const scope = w['scope'];
    out.push({
      name: w['name'],
      remaining_percent: left,
      resets_at: num(w['resets_at'], 0, 99_999_999_999),
      ...(typeof scope === 'string' && WINDOW.test(scope) ? { scope } : {}),
    });
  }
  return out;
}
const ID = /^[a-z][\da-z_-]{0,23}$/;
const ACCOUNT = /^[\da-f]{16}$/;
const PLAN = /^[\w .+-]{0,40}$/;
const STATUSES: readonly string[] = ['available', 'exhausted', 'unknown'];

export function toReport(id: string, d: Detection, quota?: QuotaReport): AgentReport {
  return {
    id,
    installed: d.installed,
    logged_in: d.loggedIn,
    plan: d.plan,
    account: d.account,
    ...(quota ? { quota } : {}),
  };
}

const num = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : null;

function readQuota(raw: unknown): QuotaReport | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const q = raw as Record<string, unknown>;
  const status = typeof q['status'] === 'string' && STATUSES.includes(q['status']) ? q['status'] : 'unknown';
  const source = typeof q['source'] === 'string' && /^[a-z]{0,12}$/.test(q['source']) ? q['source'] : '';
  const windows = readWindows(q['windows']);
  const observed = num(q['observed_at'], 0, 99_999_999_999);
  return {
    status: status as QuotaStatus,
    remaining_percent: num(q['remaining_percent'], 0, 100),
    resets_at: num(q['resets_at'], 0, 99_999_999_999),
    source,
    ...(windows.length ? { windows } : {}),
    ...(observed !== null ? { observed_at: observed } : {}),
  };
}

export function readReports(raw: unknown): AgentReport[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentReport[] = [];
  for (const item of (raw as unknown[]).slice(0, MAX_AGENTS)) {
    if (typeof item !== 'object' || item === null) continue;
    const a = item as Record<string, unknown>;
    const id = a['id'];
    if (typeof id !== 'string' || !ID.test(id) || out.some((x) => x.id === id)) continue;
    const plan = typeof a['plan'] === 'string' && PLAN.test(a['plan']) ? a['plan'] : '';
    const account = typeof a['account'] === 'string' && ACCOUNT.test(a['account']) ? a['account'] : '';
    const quota = readQuota(a['quota']);
    out.push({
      id,
      installed: a['installed'] === true,
      logged_in: typeof a['logged_in'] === 'boolean' ? a['logged_in'] : null,
      plan,
      account,
      ...(quota ? { quota } : {}),
    });
  }
  return out;
}

export const usable = (r: AgentReport | undefined): boolean => r !== undefined && r.installed && r.logged_in !== false;

const duration = (s: number): string => {
  const m = Math.max(1, Math.round(s / 60));
  if (m < 60) return `${String(m)} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${String(h)} h ${String(m % 60)} min` : `${String(h)} h`;
  return `${String(Math.round(h / 24))} days`;
};

export function windowName(name: string): string {
  return name
    .replace(/^five_hour/, '5-hour')
    .replace(/^seven_day/, '7-day')
    .replaceAll('_', ' ')
    .trim();
}

export function quotaText(q: QuotaReport | undefined, now: number): string {
  if (!q || q.status === 'unknown') return '';
  const reset = q.resets_at !== null && q.resets_at * 1000 > now ? q.resets_at - now / 1000 : null;
  const resets = reset === null ? '' : `, resets in ${duration(reset)}`;
  if (q.status === 'exhausted') return reset === null ? 'limit reached' : `limit reached, resets in ${duration(reset)}`;
  if (q.remaining_percent === null) return 'available';
  const tight = (q.windows ?? [])
    .filter((w) => w.scope === undefined)
    .find((w) => w.remaining_percent === q.remaining_percent);
  const age =
    q.observed_at !== undefined && now - q.observed_at * 1000 > READING_FRESH_MS ? now / 1000 - q.observed_at : null;
  const read = age === null ? '' : `, read ${duration(age)} ago`;
  return `${tight ? `${windowName(tight.name)} ` : ''}${String(Math.round(q.remaining_percent))}% left${resets}${read}`;
}

export function describe(r: AgentReport, now: number): string {
  if (!r.installed) return 'Not installed';
  if (r.logged_in === false) return 'Not signed in';
  const parts = [r.logged_in === true ? 'Signed in' : 'Installed'];
  if (r.plan) parts.push(r.plan);
  const q = quotaText(r.quota, now);
  if (q) parts.push(q);
  else if (r.logged_in === true && Agents.isAgent(r.id) && Agents.provider(r.id).statusLineQuota)
    parts.push('quota shows after a session Thoth started or restarted works');
  return parts.join(' · ');
}

export function summary(list: readonly AgentReport[], now: number): string {
  return list
    .filter((r) => usable(r))
    .map((r) => {
      const name = Agents.isAgent(r.id) ? Agents.provider(r.id).name : r.id;
      const more = [r.plan, quotaText(r.quota, now)].filter(Boolean);
      return more.length ? `${name} (${more.join(', ')})` : name;
    })
    .join(', ');
}
