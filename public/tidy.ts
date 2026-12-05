import type { SelectMode } from './select.js';

interface TidyDecision {
  id?: unknown;
  close?: unknown;
  reason?: unknown;
}

export interface TidyPick {
  close: Set<string>;
  hints: Map<string, string>;
}

export function pick(answer: unknown): TidyPick {
  const close = new Set<string>();
  const hints = new Map<string, string>();
  const list = (answer as { sessions?: unknown } | null | undefined)?.sessions;
  for (const d of Array.isArray(list) ? (list as (TidyDecision | null)[]) : []) {
    if (!d || typeof d.id !== 'string') continue;
    if (typeof d.reason === 'string' && d.reason !== '') hints.set(d.id, d.reason);
    if (d.close === true) close.add(d.id);
  }
  return { close, hints };
}

export function applyPick(sel: SelectMode, p: TidyPick, scope = ''): void {
  const hand = sel.selecting && sel.scope === scope ? [...sel.checked] : [];
  sel.setSelecting(true, [...hand, ...p.close], scope);
  sel.hints = p.hints;
  sel.aiTicked = new Set([...p.close].filter((id) => !hand.includes(id)));
}

export interface TidyJobView {
  id: string;
  status: string;
  at?: number;
  device?: string;
  sessions?: unknown;
  error?: string;
}

export const jobScope = (j: TidyJobView): string => j.device ?? '';

export const PENDING_MS = 30_000;

export class TidyFollow {
  starting = new Set<string>();
  private jobs: TidyJobView[] = [];
  private readonly mine = new Map<string, string>();
  private readonly watched = new Set<string>();
  private readonly ended = new Set<string>();
  private readonly missing = new Set<string>();
  private readonly startedAt = new Map<string, number>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  busy(scope: string): boolean {
    return (
      this.starting.has(scope) ||
      this.jobs.some((j) => j.status === 'running' && jobScope(j) === scope) ||
      this.pending().includes(scope)
    );
  }

  private pending(): string[] {
    return [...this.mine].filter(([id]) => !this.watched.has(id) && !this.ended.has(id)).map(([, s]) => s);
  }

  key(): string {
    const running = this.jobs.filter((j) => j.status === 'running').map((j) => jobScope(j));
    return JSON.stringify([...new Set([...this.starting, ...running, ...this.pending()])].toSorted());
  }

  started(scope: string, id: string): void {
    this.starting.delete(scope);
    for (const old of this.missing)
      if (this.mine.get(old) === scope) {
        this.mine.delete(old);
        this.ended.add(old);
      }
    this.mine.set(id, scope);
    this.startedAt.set(id, this.now());
  }

  startFailed(scope: string): void {
    this.starting.delete(scope);
  }

  update(jobs: TidyJobView[]): { apply: TidyJobView[]; errors: string[] } {
    const apply: TidyJobView[] = [];
    const errors: string[] = [];
    for (const j of jobs) {
      if (this.ended.has(j.id)) continue;
      if (j.status === 'running') {
        this.watched.add(j.id);
        continue;
      }
      this.ended.add(j.id);
      const ours = this.mine.has(j.id);
      if (j.status === 'done' && (ours || this.watched.has(j.id))) apply.push(j);
      if (j.status === 'failed' && ours) errors.push(j.error ?? 'Tidy did not finish');
    }
    const ids = new Set(jobs.map((j) => j.id));
    for (const [id, scope] of this.mine)
      if (!ids.has(id) && this.watched.has(id) && !this.ended.has(id) && !this.missing.has(id)) {
        this.missing.add(id);
        errors.push(`Tidy on ${scope || 'this computer'} stopped: ${scope || 'this computer'} does not answer`);
      }
    for (const [id, at] of this.startedAt) {
      if (this.watched.has(id) || this.ended.has(id) || ids.has(id)) {
        this.startedAt.delete(id);
        continue;
      }
      if (this.now() - at <= PENDING_MS) continue;
      this.startedAt.delete(id);
      this.watched.add(id);
      this.missing.add(id);
      const scope = this.mine.get(id) ?? '';
      const who = scope === '' ? 'this computer' : scope;
      errors.push(`Tidy on ${who} did not start: ${who} does not answer`);
    }
    this.jobs = jobs;
    return { apply, errors };
  }
}

export interface GroupInfo {
  scope: string;
  offline: boolean;
  count: number;
  busy: boolean;
  selecting: boolean;
  current: string;
  older?: boolean;
}

export function groupState(g: GroupInfo): { tidy: string; select: string; disabled: string; tidyDisabled: string } {
  const here = g.selecting && g.current === g.scope;
  const disabled = g.offline ? `${g.scope || 'This computer'} is offline` : g.count === 0 && !here ? 'No sessions' : '';
  return {
    tidy: g.busy ? 'Tidying…' : 'Tidy',
    select: here ? 'Done' : 'Select',
    disabled,
    tidyDisabled: disabled || (g.older === true ? `Update ${g.scope} to use Tidy on it` : ''),
  };
}

export interface GroupHooks {
  tidy: (scope: string) => void;
  select: (scope: string) => void;
}

export function groupButtons(g: GroupInfo, hooks: GroupHooks): HTMLButtonElement[] {
  const st = groupState(g);
  const id = g.scope === '' ? 'sidebar' : `sidebar.device.${g.scope}`;
  const t = document.createElement('button');
  t.type = 'button';
  t.className = 'side-h-tidy';
  t.textContent = st.tidy;
  t.disabled = g.busy || st.tidyDisabled !== '';
  t.title = st.tidyDisabled || 'AI suggests which sessions to close (one-off tasks that are done)';
  t.dataset['testid'] = `${id}.tidy`;
  t.dataset['scope'] = g.scope;
  t.addEventListener('click', () => {
    hooks.tidy(g.scope);
  });
  const s = document.createElement('button');
  s.type = 'button';
  s.className = 'side-h-btn';
  s.textContent = st.select;
  s.disabled = st.disabled !== '';
  if (st.disabled !== '') s.title = st.disabled;
  s.dataset['testid'] = `${id}.select`;
  s.dataset['scope'] = g.scope;
  s.addEventListener('click', () => {
    hooks.select(g.scope);
  });
  return [t, s];
}
