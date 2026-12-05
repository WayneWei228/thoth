import { isDevice, parseRemoteId, remoteId } from './peer.ts';
import type { TidyJob, TidyStatus } from './tidy_jobs.ts';

const ACTIONS = new Set(['tidyStart', 'tidyCancel']);
export const isTidyAction = (name: string): boolean => ACTIONS.has(name);

export type Decision =
  { forward: false; error?: string } | { forward: true; device: string; path: string; body: Record<string, unknown> };

export function decide(name: string, args: Record<string, unknown>, localDevice: string): Decision {
  const device = typeof args['device'] === 'string' ? args['device'] : '';
  if (device === '' || device === localDevice) return { forward: false };
  if (!isDevice(device)) return { forward: false, error: 'No such computer' };
  if (name === 'tidyCancel')
    return {
      forward: true,
      device,
      path: '/api/tidyCancel',
      body: { id: typeof args['id'] === 'string' ? args['id'] : '' },
    };
  const keep = (Array.isArray(args['keep']) ? (args['keep'] as unknown[]) : [])
    .map((k) => parseRemoteId(k))
    .filter((r) => r !== null && r.device === device && r.id.startsWith('@'))
    .map((r) => r?.id ?? '');
  return { forward: true, device, path: '/api/tidyStart', body: { keep } };
}

export type Route =
  | { here: true }
  | { here: false; forward: { device: string; path: string; body: Record<string, unknown> } }
  | { here: false; status: number; error: string };

export function route(
  name: string,
  args: Record<string, unknown>,
  o: { localDevice: string; fromOwnComputer: () => boolean },
): Route {
  if (!isTidyAction(name)) return { here: true };
  const d = decide(name, args, o.localDevice);
  if (!d.forward) return d.error === undefined ? { here: true } : { here: false, status: 400, error: d.error };
  if (o.fromOwnComputer()) return { here: false, status: 400, error: 'No such computer' };
  return { here: false, forward: { device: d.device, path: d.path, body: d.body } };
}

export const MAX_PEER_JOBS = 10;
const MAX_DECISIONS = 200;
const STATUSES = new Set<string>(['running', 'done', 'failed', 'cancelled']);
const JOB_ID = /^[\w-]{1,64}$/;

export function cleanJobs(v: unknown): TidyJob[] {
  if (!Array.isArray(v)) return [];
  const out: TidyJob[] = [];
  for (const raw of v as unknown[]) {
    if (out.length >= MAX_PEER_JOBS) break;
    const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
    if (!o || typeof o['id'] !== 'string' || !JOB_ID.test(o['id'])) continue;
    const status = o['status'];
    if (typeof status !== 'string' || !STATUSES.has(status)) continue;
    const job: TidyJob = { id: o['id'], status: status as TidyStatus, at: Number(o['at']) || 0 };
    if (Array.isArray(o['sessions'])) {
      job.sessions = (o['sessions'] as unknown[])
        .slice(0, MAX_DECISIONS)
        .map((d) => (typeof d === 'object' && d !== null ? (d as Record<string, unknown>) : {}))
        .filter((d) => typeof d['id'] === 'string' && /^@\d+$/.test(d['id']))
        .map((d) => ({
          id: String(d['id']),
          close: d['close'] === true,
          reason: typeof d['reason'] === 'string' ? d['reason'].slice(0, 80) : '',
        }));
    }
    if (typeof o['error'] === 'string') job.error = o['error'].slice(0, 300);
    out.push(job);
  }
  return out;
}

export type JobView = TidyJob & { device?: string };

export const canTidy = (v: { tidy?: unknown }): boolean => Array.isArray(v.tidy);

export function mergeJobs(
  local: readonly TidyJob[],
  peers: readonly { device: string; online?: boolean; tidy?: unknown }[],
): JobView[] {
  const out: JobView[] = [...local];
  for (const p of peers) {
    if (!isDevice(p.device) || p.online === false) continue;
    for (const j of cleanJobs(p.tidy)) {
      const { sessions, ...rest } = j;
      out.push({
        ...rest,
        device: p.device,
        ...(sessions ? { sessions: sessions.map((d) => ({ ...d, id: remoteId(p.device, d.id) })) } : {}),
      });
    }
  }
  return out;
}
