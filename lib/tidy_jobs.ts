import crypto from 'node:crypto';

import type { TidyDecision } from './tidy.ts';

export type TidyStatus = 'running' | 'done' | 'failed' | 'cancelled';

export interface TidyJob {
  id: string;
  status: TidyStatus;
  at: number;
  sessions?: TidyDecision[];
  error?: string;
}

export const KEEP_MS = 10 * 60_000;
export const MAX_JOBS = 5;

export interface TidyJobs {
  start: (keep?: string[]) => string;
  cancel: (id: string) => boolean;
  list: () => TidyJob[];
}

export function createTidyJobs(
  run: (signal: AbortSignal, keep: string[]) => Promise<TidyDecision[]>,
  onChange: () => void,
  { now = Date.now }: { now?: () => number } = {},
): TidyJobs {
  let jobs: (TidyJob & { abort: AbortController })[] = [];
  const prune = (): void => {
    const t = now();
    jobs = jobs.filter((j) => t - j.at <= KEEP_MS).slice(0, MAX_JOBS);
  };
  const finish = (id: string, patch: Partial<TidyJob>): void => {
    const j = jobs.find((x) => x.id === id);
    if (j?.status !== 'running') return;
    Object.assign(j, patch);
    onChange();
  };
  return {
    start(keep = []) {
      const id = crypto.randomUUID();
      const abort = new AbortController();
      jobs.unshift({ id, status: 'running', at: now(), abort });
      prune();
      onChange();
      run(abort.signal, keep).then(
        (sessions) => {
          finish(id, { status: 'done', sessions });
        },
        (e: unknown) => {
          finish(id, { status: 'failed', error: e instanceof Error ? e.message : String(e) });
        },
      );
      return id;
    },
    cancel(id) {
      const j = jobs.find((x) => x.id === id);
      if (j?.status !== 'running') return false;
      j.status = 'cancelled';
      j.abort.abort();
      onChange();
      return true;
    },
    list() {
      prune();
      return jobs.map(({ id, status, at, sessions, error }) => ({
        id,
        status,
        at,
        ...(sessions ? { sessions } : {}),
        ...(error === undefined ? {} : { error }),
      }));
    },
  };
}
