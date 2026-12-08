import fs from 'node:fs';

import { guardOf, type Guard } from './local_auth.ts';
import { joinInput } from './setup_page.ts';
import type { SetupResult } from './thoth_setup.ts';

export type Outcome = 'asked' | 'joined' | 'waiting' | 'ignored' | 'gone' | 'failed';
export interface Step {
  outcome: Outcome;
  message: string;
}

export interface JoinDeps {
  leftHub: () => string;
  joinedHub: () => string | null;
  waiting: () => boolean;
  connect: (link: string) => Promise<unknown>;
  ask: (hub: string) => Promise<Step>;
  view: () => Promise<unknown>;
  fail: (message: string) => Error;
}

export interface StepDeps {
  setup: (hub: string) => Promise<SetupResult>;
  wait: () => Promise<{ code: number }>;
  state: () => { state: 'joined' | 'pending' | 'none'; hub: string };
  clear: () => void;
  joined: (hub: string) => void;
}

export function problemOf(r: SetupResult): string {
  return r.code === 1 ? (r.steps.find((x) => x.status === 'failed')?.message ?? 'Joining failed') : '';
}

const hostOf = (hub: string): string => {
  try {
    return new URL(hub).host;
  } catch {
    return hub;
  }
};

export function outcomeText(o: Outcome, hub: string): string {
  const host = hostOf(hub);
  if (o === 'ignored')
    return `The brain at ${host} ignored this computer's request. On another computer choose Unignore for it in All Devices, then join again.`;
  if (o === 'gone')
    return `The brain at ${host} no longer knows this computer's request. Join again to send a new one.`;
  return '';
}

export const noticeOf = (s: Step): string => (s.outcome === 'failed' ? '' : s.message);

export function askedAt(requestFile: string): number {
  try {
    return Math.round(fs.statSync(requestFile).mtimeMs);
  } catch {
    return 0;
  }
}

function finished(d: StepDeps): Step | null {
  const s = d.state();
  if (s.state !== 'joined') return null;
  d.joined(s.hub);
  return { outcome: 'joined', message: '' };
}

export async function step(hub: string, d: StepDeps): Promise<Step> {
  if (hub !== '') {
    const r = await d.setup(hub);
    if (r.code === 1) return { outcome: 'failed', message: problemOf(r) };
    return finished(d) ?? { outcome: 'asked', message: '' };
  }
  const before = d.state();
  if (before.state !== 'pending') return { outcome: before.state === 'joined' ? 'joined' : 'gone', message: '' };
  const r = await d.wait();
  const done = finished(d);
  if (done) return done;
  if (r.code !== 4 && r.code !== 5) return { outcome: 'waiting', message: '' };
  d.clear();
  const outcome: Outcome = r.code === 4 ? 'ignored' : 'gone';
  return { outcome, message: outcomeText(outcome, before.hub) };
}

export async function join(text: unknown, d: JoinDeps): Promise<unknown> {
  const j = joinInput(text, d.leftHub());
  if ('error' in j) throw d.fail(j.error);
  if (j.kind === 'link') return await d.connect(j.link);
  const joined = d.joinedHub();
  if (joined !== null) throw d.fail(`This computer is already in the cloud brain at ${joined}. Leave it first.`);
  const r = await d.ask(j.hub);
  if (r.outcome === 'failed') throw d.fail(r.message);
  return await d.view();
}

export async function check(d: JoinDeps): Promise<unknown> {
  if (d.waiting() && d.joinedHub() === null) await d.ask('');
  return await d.view();
}

export interface CancelDeps {
  waiting: () => boolean;
  joinedHub: () => string | null;
  alone: (job: () => Promise<void>) => Promise<void>;
  withdraw: () => Promise<string>;
  clear: (notice: string) => void;
  view: () => Promise<unknown>;
}

export async function cancel(d: CancelDeps): Promise<unknown> {
  await d.alone(async () => {
    if (!d.waiting() || d.joinedHub() !== null) return;
    d.clear(await d.withdraw());
  });
  return await d.view();
}

export function withdrawNotice(code: number, hub: string): string {
  const host = hostOf(hub);
  if (code === 0) return '';
  if (code === 7)
    return `The brain at ${host} still lists this computer's request: it runs an older version that cannot drop one. Choose Ignore for it on one of your other computers.`;
  if (code === 8)
    return `The brain at ${host} had already approved this computer. Remove it there in All Devices, or join again.`;
  return `The brain at ${host} did not answer, so it may still list this computer's request. Choose Ignore for it on one of your other computers.`;
}

export function guard(text: unknown, leftHub: string): Guard | null {
  const j = joinInput(text, leftHub);
  if ('error' in j) return null;
  return guardOf('setupCloudConnect', { link: j.kind === 'link' ? j.link : j.hub });
}

export class Asker<T> {
  private running: { hub: string; p: Promise<T> } | null = null;
  private held: Promise<void> | null = null;
  private readonly run: (hub: string) => Promise<T>;

  constructor(run: (hub: string) => Promise<T>) {
    this.run = run;
  }

  async ask(hub: string): Promise<T> {
    for (;;) {
      if (this.held) {
        await this.held.catch(() => undefined);
        continue;
      }
      const now = this.running;
      if (!now) return await this.start(hub);
      if (hub === '' || hub === now.hub) return await now.p;
      await now.p.catch(() => undefined);
    }
  }

  async alone(job: () => Promise<void>): Promise<void> {
    for (;;) {
      const busy = this.held ?? this.running?.p;
      if (!busy) break;
      await busy.catch(() => undefined);
    }
    const p = job().finally(() => {
      if (this.held === p) this.held = null;
    });
    this.held = p;
    await p;
  }

  private start(hub: string): Promise<T> {
    const p = this.run(hub).finally(() => {
      if (this.running?.p === p) this.running = null;
    });
    this.running = { hub, p };
    return p;
  }
}
