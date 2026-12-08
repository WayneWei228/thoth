export const SETTLE_MS = 3000;
const has = (v: unknown): boolean => typeof v === 'string' && v !== '';
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode']);

export type HookStateName = 'idle' | 'working' | 'needs' | 'stopped';

export interface HookEventPayload {
  tool_name?: unknown;
  background_tasks?: unknown;
  agent_id?: unknown;
  tool_input?: unknown;
  notification_type?: unknown;
  session_id?: unknown;
  [key: string]: unknown;
}

export function runningTasks(payload: HookEventPayload): number {
  const list = payload.background_tasks;
  if (!Array.isArray(list)) return 0;
  return list.filter(
    (t: unknown) => typeof t === 'object' && t !== null && (t as Record<string, unknown>)['status'] === 'running',
  ).length;
}

export function hookState(event: string, payload: HookEventPayload = {}): HookStateName | null {
  switch (event) {
    case 'SessionStart': {
      return 'idle';
    }
    case 'UserPromptSubmit': {
      return 'working';
    }
    case 'PreToolUse': {
      return typeof payload.tool_name === 'string' && ASKS.has(payload.tool_name) ? 'needs' : 'working';
    }
    case 'PostToolUse': {
      return 'working';
    }
    case 'PermissionRequest': {
      return 'needs';
    }
    case 'Notification': {
      const type = typeof payload.notification_type === 'string' ? payload.notification_type : '';
      return /^(permission_prompt|elicitation_dialog)$/.test(type) ? 'needs' : null;
    }
    case 'Stop':
    case 'StopFailure': {
      return runningTasks(payload) > 0 ? 'working' : 'idle';
    }
    case 'Interrupt': {
      return runningTasks(payload) > 0 ? 'working' : 'idle';
    }
    case 'SessionEnd': {
      return 'stopped';
    }
    default: {
      return null;
    }
  }
}

const ASK_DETAIL = new Map<string, string[]>([
  ['Bash', ['command']],
  ['WebFetch', ['url']],
  ['WebSearch', ['query']],
  ['Glob', ['pattern']],
  ['Grep', ['pattern']],
  ...['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].map((t): [string, string[]] => [
    t,
    ['file_path', 'notebook_path'],
  ]),
]);
const ASK_MAX = 2000;

export interface Ask {
  tool: string;
  detail: string;
  question?: true;
  labels?: string[];
}

function firstQuestion(input: Record<string, unknown>): string {
  const qs = input['questions'];
  const first: unknown = Array.isArray(qs) ? qs[0] : undefined;
  const q = typeof first === 'object' && first !== null ? (first as Record<string, unknown>)['question'] : undefined;
  return typeof q === 'string' ? q.trim().slice(0, ASK_MAX) : '';
}

function questionLabels(input: Record<string, unknown>): string[] {
  const qs = input['questions'];
  if (!Array.isArray(qs)) return [];
  const first: unknown = qs[0];
  const opts = typeof first === 'object' && first !== null ? (first as Record<string, unknown>)['options'] : undefined;
  if (!Array.isArray(opts)) return [];
  return (opts as unknown[])
    .map((o) => (typeof o === 'object' && o !== null ? (o as Record<string, unknown>)['label'] : undefined))
    .filter((l): l is string => typeof l === 'string' && l.trim() !== '')
    .map((l) => l.trim().slice(0, 200))
    .slice(0, 12);
}

export function askOf(event: string, payload: HookEventPayload = {}): Ask | null {
  const tool = payload.tool_name;
  if (typeof tool !== 'string' || !tool) return null;
  if (event !== 'PermissionRequest' && !(event === 'PreToolUse' && ASKS.has(tool))) return null;
  const input = (
    typeof payload.tool_input === 'object' && payload.tool_input !== null ? payload.tool_input : {}
  ) as Record<string, unknown>;
  const value = (ASK_DETAIL.get(tool) ?? [])
    .map((k) => input[k])
    .find((v): v is string => typeof v === 'string' && v.trim() !== '');
  const ask: Ask = { tool, detail: (value ?? '').trim().slice(0, ASK_MAX) };
  if (ASKS.has(tool)) ask.question = true;
  const labels = questionLabels(input);
  if (ask.question === true && labels.length > 0) {
    ask.labels = labels;
    if (!ask.detail) ask.detail = firstQuestion(input);
  }
  return ask;
}

export interface HookRecord {
  state: HookStateName;
  at: number;
  sid: string;
  ask?: Ask;
  bg?: number;
}

export function applyHook(
  rec: HookRecord | null | undefined,
  event: string,
  payload: HookEventPayload = {},
  now: number = Date.now(),
): HookRecord | null {
  const state = hookState(event, payload);
  if (!state) return rec ?? null;
  if (rec && (rec.bg ?? 0) > 0 && has(payload.agent_id) && state !== 'needs') {
    if (rec.state !== 'needs') return rec;
    return { state: 'working', at: now, sid: rec.sid, bg: rec.bg ?? 0 };
  }
  const sid = typeof payload.session_id === 'string' && payload.session_id ? payload.session_id : '';
  const next: HookRecord = { state, at: now, sid: sid || (rec?.sid ?? '') };
  if (state === 'needs') {
    const ask =
      askOf(event, payload) ?? (event === 'Notification' && rec && rec.state === 'needs' ? rec.ask : undefined);
    if (ask) next.ask = ask;
  }
  const bg =
    event === 'Stop' || event === 'StopFailure' || (event === 'Interrupt' && Array.isArray(payload.background_tasks))
      ? runningTasks(payload)
      : event === 'SessionStart' || event === 'SessionEnd'
        ? 0
        : (rec?.bg ?? 0);
  if (bg > 0) next.bg = bg;
  return next;
}

export interface ScreenLike {
  state: string;
  options?: unknown[] | null;
}

export interface CombineInput {
  running: boolean;
  screen: ScreenLike;
  rec: HookRecord | null | undefined;
  idleSince?: number;
  bgGoneSince?: number;
  now?: number;
}

export function combine({
  running,
  screen,
  rec,
  idleSince = 0,
  bgGoneSince = 0,
  now = Date.now(),
}: CombineInput): string {
  if (!running) return 'stopped';
  if (!rec || rec.state === 'stopped') return screen.state;
  if (screen.state === 'starting' && rec.state === 'idle') return 'starting';
  if (screen.options && screen.options.length >= 2) return 'needs';
  if (rec.state === 'idle') return 'idle';
  const settled = (since: number): boolean => since > 0 && now - Math.max(since, rec.at) >= SETTLE_MS;
  if ((rec.bg ?? 0) > 0) {
    if (settled(bgGoneSince)) return 'idle';
    return settled(idleSince) ? 'working' : rec.state;
  }
  if (settled(idleSince)) return 'idle';
  return rec.state;
}

export interface SessionState {
  state: string;
  background: boolean;
}

export function sessionState(input: CombineInput): SessionState {
  const state = combine(input);
  const rec = input.rec;
  if (state !== 'working' || !rec || (rec.bg ?? 0) <= 0) return { state, background: false };
  const turn: HookRecord = { state: rec.state, at: rec.at, sid: rec.sid };
  if (rec.ask) turn.ask = rec.ask;
  return { state, background: combine({ ...input, rec: turn }) === 'idle' };
}

export const takesInput = (s: { state?: string; background?: boolean }): boolean =>
  s.state === 'idle' || (s.state === 'working' && s.background === true);

export interface ScreenSince {
  idleSince: number;
  bgGoneSince: number;
}

export function screenSince(
  prev: ScreenSince,
  screen: { state: string; background?: boolean | undefined },
  now: number,
): ScreenSince {
  if (screen.state !== 'idle') return { idleSince: 0, bgGoneSince: 0 };
  const idleSince = prev.idleSince || now;
  if (screen.background === true) return { idleSince, bgGoneSince: 0 };
  return { idleSince, bgGoneSince: prev.bgGoneSince || now };
}

export interface StartGate {
  starting: (id: string, now?: number) => void;
  hook: (id: string, event: string) => void;
  poll: (id: string, o: { running: boolean; idleSince: number; now?: number }) => string;
  keep: (ids: ReadonlySet<string>, listedAt: number) => void;
  waiting: (id: string) => boolean;
}

export function createStartGate(settleMs: number = SETTLE_MS): StartGate {
  const held = new Map<string, { ran: boolean; at: number }>();
  return {
    starting: (id, now = Date.now()) => {
      held.set(id, { ran: false, at: now });
    },
    hook: (id, event) => {
      if (event === 'SessionStart' || event === 'SessionEnd') held.delete(id);
    },
    poll: (id, { running, idleSince, now = Date.now() }) => {
      const h = held.get(id);
      if (!h) return '';
      if (!running) {
        if (!h.ran) return '';
        held.delete(id);
        return 'the agent process ended';
      }
      h.ran = true;
      if (idleSince > 0 && now - idleSince >= settleMs) {
        held.delete(id);
        return `idle for ${String(Math.round((now - idleSince) / 1000))} s without a SessionStart hook`;
      }
      return '';
    },
    keep: (ids, listedAt) => {
      for (const [id, h] of held) if (!ids.has(id) && h.at < listedAt) held.delete(id);
    },
    waiting: (id) => held.has(id),
  };
}

export const sendMode = (gate: StartGate, id: string, state: string): 'queue' | 'refuse' | 'type' =>
  gate.waiting(id) || state === 'stopped' ? 'queue' : state === 'starting' ? 'refuse' : 'type';

export function checkTyped(out: string | null): void {
  if (out === null) throw new Error('The message could not be typed into this session');
}
