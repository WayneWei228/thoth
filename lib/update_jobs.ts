import fs from 'node:fs';

import type { Build } from './self_update.ts';
import { UPDATE_ID, behind, appFailed } from './self_update.ts';

export type JobState = 'waiting' | 'sending' | 'queued' | 'installing' | 'done' | 'failed';

export interface Job {
  updateId: string;
  device: string;
  state: JobState;
  error: string;
  commit: string;
  at: number;
}

export type Sent = 'installing' | 'queued';

export interface HelperStatus {
  id: string;
  state: string;
  error: string;
}

export const isBusyReply = (error: string): boolean => /already running/i.test(error);

export const QUEUE_LIMIT_MS = 30 * 60_000;
export const RESEND_MS = 60_000;
export const INSTALL_LIMIT_MS = 30 * 60_000;

const RUNNING = new Set(['installing', 'restarting', 'building']);

export interface Jobs {
  get: (device: string) => Job | undefined;
  start: (device: string, updateId: string, commit: string, online: boolean) => Job;
  follow: (device: string, build: Build | null, status: HelperStatus | null, online: boolean) => void;
  waiting: () => { device: string; commit: string }[];
  forget: (device: string) => void;
  tick: () => void;
  ticking: () => boolean;
}

export interface JobsOptions {
  send: (device: string, job: Job) => Promise<Sent>;
  isOnline?: (device: string) => boolean;
  onChange?: () => void;
  now?: () => number;
  own?: () => Build;
  buildOf?: (device: string) => Build | null;
  tickMs?: number;
}

export function createJobs({
  send,
  isOnline = () => true,
  onChange = () => undefined,
  now = Date.now,
  own,
  buildOf = () => null,
  tickMs = 15_000,
}: JobsOptions): Jobs {
  const jobs = new Map<string, Job>();
  const queue = new Map<Job, { since: number; seen: string | null }>();
  const firstQueued = new WeakMap<Job, number>();
  const retries = new WeakSet<Job>();
  const steps = new WeakMap<Job, { state: string; at: number }>();
  const last = new Map<string, string>();
  const heard = new Map<string, { build: Build | null; status: HelperStatus | null; online: boolean }>();
  let timer: NodeJS.Timeout | null = null;
  const newer = (j: Job, b: Build | null): boolean =>
    own !== undefined && b !== null && b.commit !== '' && b.commit !== j.commit && !behind(own(), b);
  const set = (j: Job, state: JobState, error = ''): void => {
    if (j.state === state && j.error === error) return;
    j.state = state;
    j.error = error;
    j.at = now();
    if (state === 'done' || state === 'failed') queue.delete(j);
    clock();
    onChange();
  };
  const clock = (): void => {
    const want = [...jobs.values()].some((j) => j.state === 'queued' || j.state === 'installing');
    if (want && !timer) {
      timer = setInterval(() => {
        api.tick();
      }, tickMs);
      timer.unref();
    } else if (!want && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
  const ended = (j: Job): boolean => j.state === 'done' || j.state === 'failed';
  const run = (j: Job): void => {
    if (newer(j, buildOf(j.device))) {
      set(j, 'done');
      return;
    }
    set(j, 'sending');
    void send(j.device, j).then(
      (sent) => {
        if (jobs.get(j.device) !== j || j.state !== 'sending') return;
        if (sent === 'queued') {
          const since = firstQueued.get(j) ?? now();
          firstQueued.set(j, since);
          queue.set(j, { since, seen: last.get(j.device) ?? null });
        } else queue.delete(j);
        set(j, sent);
      },
      (e: unknown) => {
        if (jobs.get(j.device) !== j || j.state !== 'sending') return;
        if (!isOnline(j.device)) {
          queue.delete(j);
          set(j, 'waiting');
        } else set(j, 'failed', (e instanceof Error ? e.message : String(e)).slice(0, 300));
      },
    );
  };
  const api: Jobs = {
    get: (device) => jobs.get(device),
    start(device, updateId, commit, online) {
      if (!UPDATE_ID.test(updateId)) throw new Error('Bad update id');
      const old = jobs.get(device);
      if (old && (old.updateId === updateId || !ended(old))) return old;
      const job: Job = { updateId, device, state: 'waiting', error: '', commit, at: now() };
      if (buildOf(device)?.commit === commit) retries.add(job);
      jobs.set(device, job);
      if (online) run(job);
      else onChange();
      return job;
    },
    follow(device, build, status, online) {
      heard.set(device, { build, status, online });
      const key = online ? `${status?.id ?? ''}:${status?.state ?? ''}` : 'offline';
      last.set(device, key);
      const j = jobs.get(device);
      if (!j || ended(j)) return;
      if (newer(j, build) && status?.state !== 'building') {
        set(j, 'done');
        return;
      }
      const mine = status?.id === j.updateId ? status : null;
      if (mine && steps.get(j)?.state !== mine.state) steps.set(j, { state: mine.state, at: now() });
      if (j.state === 'sending' && mine && RUNNING.has(mine.state)) {
        set(j, 'installing');
        return;
      }
      if (mine?.state === 'failed' || mine?.state === 'app-failed') {
        set(j, 'failed', mine.error === '' ? 'the update failed' : mine.error);
        return;
      }
      if (
        (j.state === 'waiting' || j.state === 'sending') &&
        build?.commit === j.commit &&
        status?.state === 'app-failed' &&
        status.id !== j.updateId
      )
        retries.add(j);
      const busyThere = retries.has(j)
        ? RUNNING.has(status?.state ?? '') || (status?.state === 'app-failed' && status.id !== j.updateId)
        : status?.state === 'building';
      if (build?.commit === j.commit && !busyThere) {
        set(j, 'done');
        return;
      }
      if (j.state === 'waiting' && online) {
        const q0 = firstQueued.get(j);
        if (status?.id === j.updateId && RUNNING.has(status.state)) {
          set(j, 'installing');
          return;
        }
        if (q0 !== undefined && RUNNING.has(status?.state ?? '')) {
          queue.set(j, { since: q0, seen: key });
          set(j, 'queued');
          return;
        }
        run(j);
        return;
      }
      const q = queue.get(j);
      if (j.state === 'queued' && q) {
        if (!online) {
          queue.delete(j);
          set(j, 'waiting');
          return;
        }
        if (now() - q.since > QUEUE_LIMIT_MS) {
          queue.delete(j);
          set(j, 'failed', 'the update that runs there did not end in 30 minutes');
          return;
        }
        q.seen ??= key;
        if ((!RUNNING.has(status?.state ?? '') && key !== q.seen) || now() - j.at >= RESEND_MS) run(j);
      }
    },
    waiting: () =>
      [...jobs.values()]
        .filter((j) => j.state === 'waiting' || j.state === 'queued')
        .map((j) => ({ device: j.device, commit: j.commit })),
    forget(device) {
      const j = jobs.get(device);
      if (!j) return;
      queue.delete(j);
      jobs.delete(device);
      heard.delete(device);
      last.delete(device);
      clock();
      onChange();
    },
    tick() {
      for (const j of [...jobs.values()]) {
        if (j.state === 'installing' && now() - Math.max(j.at, steps.get(j)?.at ?? 0) > INSTALL_LIMIT_MS) {
          set(j, 'failed', 'the update did not finish in 30 minutes there (it may have restarted in the middle)');
          continue;
        }
        if (j.state !== 'queued') continue;
        const h = heard.get(j.device);
        api.follow(j.device, h?.build ?? null, h?.status ?? null, h?.online ?? isOnline(j.device));
      }
    },
    ticking: () => timer !== null,
  };
  return api;
}

export function readWaiting(file: string): string[] {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(o)) return [];
    return o
      .map((x) => (typeof x === 'object' && x !== null ? (x as Record<string, unknown>)['device'] : null))
      .filter((d): d is string => typeof d === 'string' && /^[\w.-]{1,64}$/.test(d));
  } catch {
    return [];
  }
}

export function writeWaiting(file: string, list: readonly { device: string; commit: string }[]): void {
  if (list.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  const tmp = `${file}.${String(process.pid)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function stepText(job: Job, status: HelperStatus | null, online: boolean): string {
  if (job.state === 'waiting') return 'updates when it is online';
  if (job.state === 'sending') return 'sending the update…';
  if (job.state === 'queued') {
    const what = status && RUNNING.has(status.state) ? helperStep(status.state) : '';
    return `waits for the update running there${what ? ` (${what})` : ''}`;
  }
  const mine = status?.id === job.updateId ? status.state : '';
  if (mine === 'restarting' || (!online && mine !== 'building')) return 'restarting…';
  if (mine === 'building') return 'building the app…';
  return 'installing…';
}

const helperStep = (state: string): string =>
  state === 'building' ? 'building the app' : state === 'restarting' ? 'restarting' : 'installing';

export function peerStatus(
  own: Build,
  build: Build | null,
  job: Job | undefined,
  status: HelperStatus | null = null,
  online = true,
): { update: string; error: string; progress: string } {
  if (job && job.state !== 'done' && job.state !== 'failed')
    return { update: 'updating', error: '', progress: stepText(job, status, online) };
  const old = behind(own, build);
  if (job?.state === 'failed' && old) return { update: 'failed', error: job.error, progress: '' };
  if (appFailed(own, build, status)) return { update: 'failed', error: status?.error ?? '', progress: '' };
  return { update: old ? 'needed' : '', error: '', progress: '' };
}

export const outdated = (rows: readonly { device: string; update: string }[]): string[] =>
  rows.filter((r) => r.update === 'needed' || r.update === 'failed').map((r) => r.device);
