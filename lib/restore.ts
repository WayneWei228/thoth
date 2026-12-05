import fs from 'node:fs';

export const GRACE_MS = 60_000;
const SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export interface PanelWindow {
  id: string;
  index?: number;
  name: string;
  folder: string;
  sid?: string | null;
  agent?: string | null;
  running?: boolean;
}
export interface SavedWindow {
  id: string;
  index: number | null;
  name: string;
  folder: string;
  sid: string;
  agent: string;
  running: boolean;
}
export interface PlannedWindow {
  id: string;
  index: number | null;
  name: string;
  folder: string;
  sid: string;
  agent: string;
  run: boolean;
}

export function record(sessions: PanelWindow[], lastRun: Map<string, number>, now: number = Date.now()): SavedWindow[] {
  const ids = new Set(sessions.map((s) => s.id));
  for (const id of lastRun.keys()) if (!ids.has(id)) lastRun.delete(id);
  return sessions.map((s) => {
    if (s.running === true) lastRun.set(s.id, now);
    const running = s.running === true || now - (lastRun.get(s.id) ?? 0) < GRACE_MS;
    const sid = s.sid ?? '';
    return {
      id: s.id,
      index: Number.isInteger(s.index) ? (s.index ?? null) : null,
      name: s.name,
      folder: s.folder,
      sid: SID.test(sid) ? sid : '',
      agent: (s.agent ?? '') || 'claude',
      running,
    };
  });
}

export function fromConf(text: string): SavedWindow[] {
  return text
    .split('\n')
    .filter((l) => l.trim() !== '' && !l.trim().startsWith('#'))
    .map((l) => {
      const [name = '', folder = '', sid = '', agent = ''] = l.split('|').map((x) => x.trim());
      return { id: '', index: null, name, folder, sid, agent: agent || 'claude', running: false };
    })
    .filter((w) => w.name);
}

export interface WindowLike {
  id?: string | null;
  index?: number | null;
  name?: string | null;
  folder?: string | null;
  sid?: string | null;
  agent?: string | null;
  running?: boolean | null;
}

export function plan(
  saved: (WindowLike | null)[] | null | undefined,
  confText: string | null | undefined,
  held: (sid: string) => boolean = () => false,
  exists: (p: string) => boolean = fs.existsSync,
): PlannedWindow[] {
  const list: (WindowLike | null)[] = Array.isArray(saved) && saved.length > 0 ? saved : fromConf(confText ?? '');
  const out: PlannedWindow[] = [];
  for (const w of list) {
    const name = w?.name ?? '';
    const folder = w?.folder ?? '';
    if (!w || !name || !folder || !exists(folder)) continue;
    const sid = w.sid ?? '';
    out.push({
      id: idNumber(w.id ?? '') === null ? '' : (w.id ?? ''),
      index: Number.isInteger(w.index) ? (w.index ?? null) : null,
      name,
      folder,
      sid: SID.test(sid) ? sid : '',
      agent: (w.agent ?? '') || 'claude',
      run: w.running === true && SID.test(sid) && !held(sid),
    });
  }
  return out;
}

export interface PresentWindow {
  sid: string;
  name: string;
  folder: string;
}

export function presentWindows(text: string | null): PresentWindow[] {
  return (text ?? '')
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [sid = '', label = '', name = '', folder = '', cwd = ''] = row.split('\t');
      return { sid, name: label || name, folder: folder || cwd };
    });
}

export function missing(windows: PlannedWindow[], present: PresentWindow[]): PlannedWindow[] {
  const sids = new Set(present.map((p) => p.sid).filter(Boolean));
  const named = new Set(present.map((p) => `${p.name}\n${p.folder}`));
  return windows.filter((w) => (w.sid ? !sids.has(w.sid) : !named.has(`${w.name}\n${w.folder}`)));
}

export function isLastWindow(windowIds: string | null, id: string): boolean {
  const ids = (windowIds ?? '').split('\n').filter(Boolean);
  return ids.length === 1 && ids[0] === id;
}

export function load(file: string): unknown[] | null {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(v) ? (v as unknown[]) : null;
  } catch {
    return null;
  }
}

let lastText = '';
export function save(file: string, list: unknown): boolean {
  const text = JSON.stringify(list, null, 1);
  if (text === lastText) return false;
  try {
    fs.writeFileSync(file + '.tmp', text);
    fs.renameSync(file + '.tmp', file);
    lastText = text;
    return true;
  } catch {
    return false;
  }
}

export const MAX_GAP = 1000;

export function idNumber(id: string): number | null {
  const m = /^@(\d{1,7})$/.exec(id);
  return m ? Number(m[1]) : null;
}

export function buildOrder<T extends { id: string }>(windows: T[]): T[] {
  const withId = windows.filter((w) => idNumber(w.id) !== null);
  const without = windows.filter((w) => idNumber(w.id) === null);
  return [...withId.sort((a, b) => (idNumber(a.id) ?? 0) - (idNumber(b.id) ?? 0)), ...without];
}

export function burnCount(next: number, id: string): number {
  const want = idNumber(id);
  return want === null || want <= next || want - next > MAX_GAP ? 0 : want - next;
}

export const GAP_PREFIX = 'cc-id-gap-';

export function burnCommands(session: string, name: string, count: number): string[][] {
  const calls: string[][] = [];
  for (let left = count; left > 0; left -= 50) {
    const cmds: string[] = [];
    for (let i = 0; i < Math.min(50, left); i++) {
      if (cmds.length) cmds.push(';');
      cmds.push(
        'new-window',
        '-d',
        '-n',
        name,
        '-t',
        `${session}:`,
        'sleep 30',
        ';',
        'kill-window',
        '-t',
        `${session}:=${name}`,
      );
    }
    calls.push(cmds);
  }
  return calls;
}

const TEMP_INDEX = 10_000;
export function moves(built: { id: string; index: number | null }[], others: string[] = []): [string, number][] {
  const placed = built.filter((b): b is { id: string; index: number } => b.index !== null);
  return [
    ...others.map((id, i): [string, number] => [id, 2 * TEMP_INDEX + i]),
    ...placed.map((b): [string, number] => [b.id, TEMP_INDEX + b.index]),
    ...placed.map((b): [string, number] => [b.id, b.index]),
  ];
}

export function nextId(next: number, text: string | null): number {
  let n = next;
  for (const row of (text ?? '').split('\n')) {
    const id = idNumber(row.trim());
    if (id !== null && id + 1 > n) n = id + 1;
  }
  return n;
}

export function idStep(next: number, windows: string | null, want: string): { burn: number; next: number } {
  const n = nextId(next, windows);
  const burn = burnCount(n, want);
  return { burn, next: n + burn };
}

export function notSaved(window: string): boolean {
  return window.startsWith(GAP_PREFIX);
}

export function windowsWithIds(text: string | null): (PresentWindow & { id: string; window: string })[] {
  return (text ?? '')
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [id = '', sid = '', label = '', name = '', folder = '', cwd = ''] = row.split('\t');
      return { id, sid, name: label || name, folder: folder || cwd, window: name };
    });
}

export function matchSaved(
  present: (PresentWindow & { id: string; window: string })[],
  saved: PlannedWindow[],
  skip: (window: string) => boolean,
): { built: { id: string; index: number | null }[]; others: string[] } {
  const left = [...saved];
  const built: { id: string; index: number | null }[] = [];
  const others: string[] = [];
  for (const p of present) {
    if (skip(p.window)) continue;
    const i = left.findIndex((w) => (w.sid ? w.sid === p.sid : w.name === p.name && w.folder === p.folder));
    if (i < 0) {
      others.push(p.id);
      continue;
    }
    built.push({ id: p.id, index: left[i]?.index ?? null });
    left.splice(i, 1);
  }
  return { built, others };
}
