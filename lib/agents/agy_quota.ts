import type { LimitHit } from './limits.ts';
import { snapshot, type RawWindow } from './probe.ts';
import { readingOf, type ProbeReading } from './quota.ts';
import { resetAt } from './reset.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);

export const USAGE_ARGS = ['-p', '/usage', '--output-format', 'json'] as const;
export const PROBE_TIMEOUT_MS = 15_000;
const MAIN_GROUP = 'gemini';
const BUCKET = /^([a-z\d]{1,16})-(5h|weekly)$/;
const WINDOW_NAME: Record<string, string> = { '5h': 'five_hour', weekly: 'weekly' };
const UNKNOWN: ProbeReading = { status: 'unknown', remaining_percent: null, resets_at: null };

function resetTime(bucket: Obj): string | null {
  const at = bucket['reset_time'];
  return typeof at === 'string' && Date.parse(at) > 0 ? at : null;
}

function leftOf(bucket: Obj, resets: string | null): number | null {
  const fraction = bucket['remaining_fraction'];
  if (fraction === undefined) return resets === null ? null : 0;
  return typeof fraction === 'number' && Number.isFinite(fraction) ? fraction * 100 : null;
}

export function usageWindows(usage: unknown): RawWindow[] {
  const out: RawWindow[] = [];
  for (const group of list(obj(obj(obj(usage)?.['command'])?.['data'])?.['groups']))
    for (const b of list(obj(group)?.['buckets'])) {
      const bucket = obj(b);
      const m = BUCKET.exec(typeof bucket?.['id'] === 'string' ? bucket['id'] : '');
      if (!bucket || !m) continue;
      const [, family = '', span = ''] = m;
      const resets = resetTime(bucket);
      const w: RawWindow = {
        name: WINDOW_NAME[span] ?? span,
        remaining_percent: leftOf(bucket, resets),
        resets_at: resets,
      };
      out.push(family === MAIN_GROUP ? w : { ...w, scope: family });
    }
  return out.slice(0, 16);
}

export function agyUsageReading(stdout: string | null, nowMs: number): ProbeReading {
  if (stdout === null) return { ...UNKNOWN };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return { ...UNKNOWN };
  }
  if (obj(parsed)?.['status'] !== 'SUCCESS') return { ...UNKNOWN };
  const s = snapshot(usageWindows(parsed), nowMs);
  return s.status === 'unknown' ? { ...UNKNOWN } : readingOf(s);
}

export type Run = (bin: string, args: string[], timeoutMs: number) => Promise<string | null>;

export async function probeAgy(
  bin: string | null,
  ownDir: string,
  run: Run,
  nowMs: () => number,
): Promise<ProbeReading> {
  if (bin === null) return { ...UNKNOWN };
  const args = [...(ownDir ? [`--gemini_dir=${ownDir}`] : []), ...USAGE_ARGS];
  return agyUsageReading(await run(bin, args, PROBE_TIMEOUT_MS), nowMs());
}

const QUOTA = /RESOURCE_EXHAUSTED|quota|\b429\b|exhausted your capacity|rate.?limit/i;
const AFTER = /\breset after\s+((?:\d{1,4}h)?(?:\d{1,4}m)?(?:\d{1,6}(?:\.\d+)?s)?)\b/i;
const PART = /(\d+(?:\.\d+)?)([hms])/g;
const UNIT_S: Record<string, number> = { h: 3600, m: 60, s: 1 };

export function resetAfter(text: string, nowMs: number): number | null {
  const span = AFTER.exec(text.slice(0, 4096))?.[1] ?? '';
  let seconds = 0;
  for (const [, n = '0', unit = 's'] of span.matchAll(PART)) seconds += Number(n) * (UNIT_S[unit] ?? 0);
  return seconds > 0 ? Math.ceil(nowMs / 1000 + seconds) : null;
}

const GEMINI_MODEL = /^gemini[\w.-]*$/i;
const MAX_HOOK_RESET_S = 7 * 86_400;

export function agyHookLimit(event: string, payload: unknown, nowMs: number): LimitHit | null {
  const p = obj(payload);
  const error = p?.['error'];
  const model = p?.['model'];
  if (event !== 'StopFailure' || typeof error !== 'string' || !QUOTA.test(error)) return null;
  if (typeof model !== 'string' || !GEMINI_MODEL.test(model)) return null;
  const resetsAt = resetAfter(error, nowMs) ?? resetAt(error, nowMs);
  if (resetsAt === null || resetsAt > nowMs / 1000 + MAX_HOOK_RESET_S) return null;
  return { at: nowMs, resetsAt };
}
