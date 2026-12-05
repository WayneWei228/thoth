import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

import serializeAddon from '@xterm/addon-serialize';
import xtermHeadless from '@xterm/headless';

import * as Argv from './argv.ts';
import { capture } from './capture.ts';
import { expand } from './format.ts';
import { keyBytes } from './keys.ts';
import { queryFilter } from './queries.ts';

const { Terminal } = xtermHeadless;
const { SerializeAddon } = serializeAddon;
type HeadlessTerminal = InstanceType<typeof Terminal>;
type Serializer = InstanceType<typeof SerializeAddon>;

export interface Pty {
  readonly pid: number;
  readonly process: string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  shellName?: string;
  destroy?: () => void;
  onData(cb: (d: string) => void): unknown;
  onExit(cb: (e: { exitCode: number; signal?: number | undefined }) => void): unknown;
}
export interface SpawnOpts {
  shell: string;
  command: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}
export type Spawner = (opts: SpawnOpts) => Pty;

export interface Result {
  code: number;
  out: string;
  err: string;
}

interface Viewer {
  data: (d: string) => void;
  end: () => void;
}
export interface PaneHandle {
  write: (d: string) => void;
  resize: (cols: number, rows: number) => void;
  replay: () => string;
  watch: (v: Viewer) => () => void;
}

interface Pane {
  id: number;
  pty: Pty;
  term: HeadlessTerminal;
  serializer: Serializer;
  cwd: string;
  activity: number;
  viewers: Set<Viewer>;
  exited: boolean;
  closed: Promise<void>;
  close: () => void;
}
interface Window {
  id: number;
  index: number;
  name: string;
  options: Map<string, string>;
  pane: Pane;
  session: Session;
}
interface Session {
  name: string;
  id: number;
  windows: Window[];
  options: Map<string, string>;
  created: number;
}

export const REPLAY_HISTORY = 1000;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

export class Mux {
  private readonly sessions: Session[] = [];
  private readonly globalOptions = new Map<string, string>([['history-limit', '2000']]);
  private readonly globalEnv = new Map<string, string>();
  private readonly buffers = new Map<string, string>();
  private nextWindow = 0;
  private nextPane = 0;
  private nextSession = 0;
  private lastSize: { cols: number; rows: number } | null = null;
  onEmpty: () => void = () => {};

  private readonly spawn: Spawner;
  private readonly baseEnv: Record<string, string>;

  private readonly killGraceMs: number;
  private readonly listProcesses: () => Promise<ProcessRow[]>;
  private readonly foreground: ((panePid: number, fallback: string) => string) | undefined;
  private readonly freshForeground: ((panePids: number[]) => Promise<void>) | undefined;
  private readonly pendingKills = new Set<() => void>();
  private readonly settledWaiters: (() => void)[] = [];

  constructor(
    spawn: Spawner,
    baseEnv: Record<string, string> = {},
    opts: {
      killGraceMs?: number;
      listProcesses?: () => Promise<ProcessRow[]>;
      foreground?: (panePid: number, fallback: string) => string;
      freshForeground?: (panePids: number[]) => Promise<void>;
    } = {},
  ) {
    this.spawn = spawn;
    this.baseEnv = baseEnv;
    this.killGraceMs = opts.killGraceMs ?? 2000;
    this.listProcesses = opts.listProcesses ?? psTable;
    this.foreground = opts.foreground;
    this.freshForeground = opts.freshForeground;
  }

  async run(argv: string[], stdin = '', cwd = os.homedir()): Promise<Result> {
    const list = Argv.splitList(argv);
    if (list.length === 0) return { code: 1, out: '', err: 'no command' };
    let out = '';
    for (const words of list) {
      try {
        out += await this.one(Argv.parse(words), stdin, cwd);
      } catch (e) {
        return { code: 1, out, err: msg(e) };
      }
    }
    return { code: 0, out, err: '' };
  }

  paneOf(target: string): PaneHandle {
    const p = this.window(target).pane;
    return {
      write: (d) => {
        if (!p.exited) p.pty.write(d);
      },
      resize: (c, r) => {
        this.resizePane(p, c, r);
      },
      replay: () => `\u001Bc${p.serializer.serialize({ scrollback: REPLAY_HISTORY })}`,
      watch: (v) => {
        if (p.exited) {
          v.end();
          return () => {};
        }
        p.viewers.add(v);
        return () => p.viewers.delete(v);
      },
    };
  }

  get empty(): boolean {
    return this.sessions.length === 0;
  }

  killAll(): void {
    const table = this.sessions.length > 0 ? this.processTable() : Promise.resolve([]);
    for (const s of [...this.sessions]) for (const w of [...s.windows]) this.killWindow(w, table);
  }

  private processTable(): Promise<ProcessRow[]> {
    if (process.platform === 'win32') return Promise.resolve([]);
    return this.listProcesses().catch(() => []);
  }

  private async one(c: Argv.Parsed, stdin: string, clientCwd: string): Promise<string> {
    const f = (k: string): string | undefined => c.flags.get(k);
    const has = (k: string): boolean => c.flags.has(k);
    switch (c.name) {
      case 'new-session': {
        if (has('t')) throw new Error('new-session -t (grouped sessions) is not supported by thoth-mux');
        const name = f('s') ?? this.freeSessionName();
        if (name.includes(':') || name.includes('.')) throw new Error(`bad session name: ${name}`);
        if (this.sessions.some((s) => s.name === name)) throw new Error(`duplicate session: ${name}`);
        const x = f('x');
        const y = f('y');
        if (x !== undefined || y !== undefined)
          this.lastSize = clampSize(Number(x ?? DEFAULT_COLS), Number(y ?? DEFAULT_ROWS)) ?? this.lastSize;
        const s: Session = { name, id: this.nextSession++, windows: [], options: new Map(), created: now() };
        this.sessions.push(s);
        let w: Window;
        try {
          w = this.newWindow(s, f('n'), f('c') ?? clientCwd, c.multi.get('e') ?? [], c.args);
        } catch (e) {
          this.sessions.splice(this.sessions.indexOf(s), 1);
          throw e;
        }
        return has('P') ? `${this.format(f('F') ?? '#{session_name}:', w)}\n` : '';
      }
      case 'new-window': {
        const s = this.sessionOf(f('t') ?? '');
        const w = this.newWindow(s, f('n'), f('c') ?? clientCwd, c.multi.get('e') ?? [], c.args);
        return has('P') ? `${this.format(f('F') ?? '#{session_name}:#{window_index}.0', w)}\n` : '';
      }
      case 'set-option': {
        const [name = '', value = ''] = c.args;
        if (!name) throw new Error('set-option: no option name');
        const map = this.optionMap(has('g'), has('w'), f('t'));
        if (has('u')) map.delete(name);
        else if (!has('o') || !map.has(name)) map.set(name, value);
        return '';
      }
      case 'show-options': {
        const map = this.optionMap(has('g'), has('w'), f('t'));
        const [name] = c.args;
        let entries: [string, string][] = [...map];
        if (name !== undefined) {
          const v = map.get(name);
          entries = v === undefined ? [] : [[name, v]];
          if (v === undefined && !has('q')) throw new Error(`invalid option: ${name}`);
        }
        return entries.map(([k, v]) => (has('v') ? `${v}\n` : `${k} ${quote(v)}\n`)).join('');
      }
      case 'rename-window': {
        this.window(f('t') ?? '').name = c.args[0] ?? '';
        return '';
      }
      case 'kill-window': {
        this.killWindow(this.window(f('t') ?? ''));
        return '';
      }
      case 'kill-session': {
        const s = this.sessionOf(f('t') ?? '');
        const table = this.processTable();
        for (const w of [...s.windows]) this.killWindow(w, table);
        this.dropSession(s);
        return '';
      }
      case 'kill-server': {
        this.killAll();
        return '';
      }
      case 'has-session': {
        this.sessionOf(f('t') ?? '');
        return '';
      }
      case 'list-windows': {
        const pick = (): Window[] =>
          has('a') ? this.sessions.flatMap((s) => s.windows) : this.sessionOf(f('t') ?? '').windows;
        const fmt = f('F') ?? '#{window_index}: #{window_name}';
        await this.freshFor(fmt, pick());
        return pick()
          .map((w) => `${this.format(fmt, w)}\n`)
          .join('');
      }
      case 'list-panes': {
        const pick = (): Window[] => {
          if (has('a')) return this.sessions.flatMap((s) => s.windows);
          if (has('s')) return this.sessionOf(f('t') ?? '').windows;
          return [this.window(f('t') ?? '')];
        };
        const fmt = f('F') ?? '#{pane_index}: #{pane_id}';
        await this.freshFor(fmt, pick());
        return pick()
          .map((w) => `${this.format(fmt, w)}\n`)
          .join('');
      }
      case 'list-sessions': {
        const fmt = f('F') ?? '#{session_name}: #{session_windows} windows';
        return this.sessions.map((s) => `${this.formatSession(fmt, s)}\n`).join('');
      }
      case 'display-message': {
        await this.freshFor(c.args[0] ?? '', [this.window(f('t') ?? '')]);
        const text = this.format(c.args[0] ?? '', this.window(f('t') ?? ''));
        return has('p') ? `${text}\n` : '';
      }
      case 'send-keys': {
        const w = this.window(f('t') ?? '');
        const modes = { appCursor: w.pane.term.modes.applicationCursorKeysMode };
        const times = Math.max(1, Math.floor(Number(f('N') ?? 1)) || 1);
        const data = c.args.map((k) => (has('l') ? k : keyBytes(k, modes))).join('');
        for (let i = 0; i < times; i++) this.write(w.pane, data);
        return '';
      }
      case 'load-buffer': {
        if (c.args[0] !== '-') throw new Error('load-buffer: only - (standard input) is supported');
        this.buffers.set(f('b') ?? 'buffer0', stdin);
        return '';
      }
      case 'paste-buffer': {
        const name = f('b') ?? 'buffer0';
        const text = this.buffers.get(name);
        if (text === undefined) throw new Error(`no buffer ${name}`);
        const w = this.window(f('t') ?? '');
        const body = has('r') ? text : text.replaceAll('\n', f('s') ?? '\r');
        const bracket = has('p') && w.pane.term.modes.bracketedPasteMode;
        this.write(w.pane, bracket ? `\u001B[200~${body}\u001B[201~` : body);
        if (has('d')) this.buffers.delete(name);
        return '';
      }
      case 'delete-buffer': {
        const name = f('b') ?? 'buffer0';
        if (!this.buffers.delete(name)) throw new Error(`unknown buffer: ${name}`);
        return '';
      }
      case 'capture-pane': {
        const w = this.window(f('t') ?? '');
        await Promise.race([flush(w.pane.term), w.pane.closed]);
        if (w.pane.exited) throw new Error('pane is dead');
        const text = capture(w.pane.term.buffer.active, w.pane.term.rows, w.pane.term.cols, {
          start: lineArg(f('S'), -Infinity),
          end: lineArg(f('E'), Infinity),
          join: has('J'),
          keepSpaces: has('J') || has('N'),
          escapes: has('e'),
        });
        if (has('p')) return text;
        this.buffers.set(f('b') ?? 'buffer0', text);
        return '';
      }
      case 'set-environment': {
        const [key = '', value = ''] = c.args;
        if (!key) throw new Error('set-environment: no variable name');
        if (has('u')) this.globalEnv.delete(key);
        else this.globalEnv.set(key, value);
        return '';
      }
      case 'select-window': {
        this.window(f('t') ?? '');
        return '';
      }
      case 'resize-window': {
        const w = this.window(f('t') ?? '');
        this.resizePane(w.pane, Number(f('x') ?? w.pane.term.cols), Number(f('y') ?? w.pane.term.rows));
        return '';
      }
      case 'attach-session':
        throw new Error('attach-session needs a terminal: run it from the thoth-mux command line');
      default:
        throw new Error(`unknown command: ${c.name}`);
    }
  }

  private newWindow(s: Session, name: string | undefined, cwd: string, envArgs: string[], command: string[]): Window {
    const dir = cwd === '' ? os.homedir() : cwd;
    const paneId = this.nextPane;
    const env: Record<string, string> = { ...this.baseEnv };
    for (const [k, v] of this.globalEnv) env[k] = v;
    for (const kv of envArgs) {
      const at = kv.indexOf('=');
      if (at > 0) env[kv.slice(0, at)] = kv.slice(at + 1);
    }
    env['TMUX_PANE'] = `%${String(paneId)}`;
    env['TERM'] = 'xterm-256color';
    const size = this.lastSize ?? { cols: DEFAULT_COLS, rows: DEFAULT_ROWS };
    const shell = this.globalOptions.get('default-shell') ?? '';
    const pty = this.spawn({ shell, command, cwd: dir, env, cols: size.cols, rows: size.rows });
    this.nextPane++;
    const term = new Terminal({
      cols: size.cols,
      rows: size.rows,
      scrollback: Number(this.globalOptions.get('history-limit') ?? 2000) || 2000,
      allowProposedApi: true,
      ...(process.platform === 'win32'
        ? { windowsPty: { backend: 'conpty' as const, buildNumber: windowsBuild() } }
        : {}),
    });
    const serializer = new SerializeAddon();
    term.loadAddon(serializer);
    let close: () => void = () => {};
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    const pane: Pane = {
      id: paneId,
      pty,
      term,
      serializer,
      cwd: dir,
      activity: now(),
      viewers: new Set(),
      exited: false,
      closed,
      close,
    };
    const forViewers = queryFilter();
    const indexes = new Set(s.windows.map((x) => x.index));
    let index = 0;
    while (indexes.has(index)) index++;
    const w: Window = { id: this.nextWindow++, index, name: name ?? '', options: new Map(), pane, session: s };
    s.windows.push(w);
    s.windows.sort((a, b) => a.index - b.index);
    term.onData((d) => {
      if (!pane.exited) pty.write(d);
    });
    pty.onData((d) => {
      if (pane.exited) return;
      pane.activity = now();
      term.write(d, () => {
        const shown = forViewers(d);
        if (shown) for (const v of pane.viewers) v.data(shown);
      });
    });
    pty.onExit(() => {
      if (pane.exited) return;
      pane.exited = true;
      this.removeWindow(w);
      if (this.sessions.length === 0) this.onEmpty();
    });
    return w;
  }

  private resizePane(p: Pane, cols: number, rows: number): void {
    const size = clampSize(cols, rows);
    if (!size) return;
    this.lastSize = size;
    if (size.cols === p.term.cols && size.rows === p.term.rows) return;
    p.term.resize(size.cols, size.rows);
    if (!p.exited) p.pty.resize(size.cols, size.rows);
  }

  private write(p: Pane, data: string): void {
    if (p.exited) throw new Error('pane is dead');
    p.pty.write(data);
  }

  private killWindow(w: Window, table?: Promise<ProcessRow[]>): void {
    if (!w.pane.exited) {
      w.pane.exited = true;
      const p = w.pane.pty;
      try {
        if (process.platform === 'win32') p.kill();
        else this.hangUp(p, table ?? this.processTable());
      } catch {}
    }
    this.removeWindow(w);
  }

  private hangUp(p: Pty, table: Promise<ProcessRow[]>): void {
    let pids = [p.pid];
    let listed = false;
    let hurry = false;
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    const signal = (targets: number[], sig: NodeJS.Signals): void => {
      for (const target of targets)
        try {
          process.kill(target, sig);
        } catch {}
    };
    const finish = async (): Promise<void> => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      const later = await this.processTable();
      const targets = new Set([-p.pid, ...pids]);
      for (const pid of pids) for (const d of descendants(later, pid)) targets.add(d);
      signal([...targets], 'SIGKILL');
      this.pendingKills.delete(hurryUp);
      if (this.pendingKills.size === 0) for (const done of this.settledWaiters.splice(0)) done();
    };
    const hurryUp = (): void => {
      hurry = true;
      if (listed) void finish();
    };
    this.pendingKills.add(hurryUp);
    void table.then((t) => {
      pids = [p.pid, ...descendants(t, p.pid)];
      signal([-p.pid, ...pids], 'SIGHUP');
      try {
        if (p.destroy) p.destroy();
      } catch {}
      listed = true;
      if (hurry) void finish();
      else {
        timer = setTimeout(() => void finish(), this.killGraceMs);
        timer.unref();
      }
    });
  }

  settled(now = false): Promise<void> {
    if (now) for (const fire of [...this.pendingKills]) fire();
    if (this.pendingKills.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.settledWaiters.push(resolve));
  }

  private removeWindow(w: Window): void {
    const s = w.session;
    const at = s.windows.indexOf(w);
    if (at < 0) return;
    s.windows.splice(at, 1);
    for (const v of w.pane.viewers) v.end();
    w.pane.viewers.clear();
    w.pane.close();
    w.pane.term.dispose();
    if (s.windows.length === 0) this.dropSession(s);
  }

  private freeSessionName(): string {
    let n = 0;
    while (this.sessions.some((s) => s.name === String(n))) n++;
    return String(n);
  }

  private dropSession(s: Session): void {
    const at = this.sessions.indexOf(s);
    if (at >= 0) this.sessions.splice(at, 1);
  }

  private sessionOf(target: string): Session {
    const t = target.replace(/:.*$/, '');
    if (t === '') {
      const s = this.sessions[0];
      if (!s) throw new Error('no sessions');
      return s;
    }
    if (t.startsWith('@') || t.startsWith('%')) return this.window(t).session;
    const s = t.startsWith('$')
      ? this.sessions.find((x) => `$${String(x.id)}` === t)
      : this.sessions.find((x) => x.name === t.replace(/^=/, ''));
    if (!s) throw new Error(`can't find session: ${t.replace(/^=/, '')}`);
    return s;
  }

  private window(target: string): Window {
    const all = this.sessions.flatMap((s) => s.windows);
    const byId = (t: string): Window | undefined => {
      if (t.startsWith('@')) return all.find((w) => `@${String(w.id)}` === t);
      if (t.startsWith('%')) return all.find((w) => `%${String(w.pane.id)}` === t.replace(/\.\d+$/, ''));
      return undefined;
    };
    const colon = target.indexOf(':');
    if (colon < 0) {
      if (target.startsWith('@') || target.startsWith('%')) {
        const w = byId(target);
        if (!w) throw new Error(`can't find window: ${target}`);
        return w;
      }
      const w = this.sessionOf(target).windows[0];
      if (!w) throw new Error(`can't find window: ${target}`);
      return w;
    }
    const s = this.sessionOf(target.slice(0, colon));
    const spec = target.slice(colon + 1).replace(/\.\d+$/, '');
    let w: Window | undefined;
    if (spec === '') w = s.windows[0];
    else if (spec.startsWith('@') || spec.startsWith('%')) w = byId(spec);
    else if (spec.startsWith('=')) w = s.windows.find((x) => this.nameOf(x) === spec.slice(1));
    else if (/^\d+$/.test(spec)) w = s.windows.find((x) => String(x.index) === spec);
    else w = s.windows.find((x) => this.nameOf(x) === spec);
    if (w?.session !== s) throw new Error(`can't find window: ${spec}`);
    return w;
  }

  private optionMap(global: boolean, windowOpt: boolean, target: string | undefined): Map<string, string> {
    if (global) return this.globalOptions;
    if (windowOpt) return this.window(target ?? '').options;
    return this.sessionOf(target ?? '').options;
  }

  private async freshFor(fmt: string, windows: Window[]): Promise<void> {
    const shows =
      fmt.includes('pane_current_command') || (fmt.includes('window_name') && windows.some((w) => w.name === ''));
    if (!this.freshForeground || !shows || windows.length === 0) return;
    await this.freshForeground(windows.map((w) => w.pane.pty.pid));
  }

  private nameOf(w: Window): string {
    return w.name === '' ? this.paneCommand(w.pane) : w.name;
  }

  private paneCommand(p: Pane): string {
    return this.foreground ? this.foreground(p.pty.pid, p.pty.shellName ?? '') : currentCommand(p);
  }

  private format(fmt: string, w: Window): string {
    return expand(fmt, (name) => this.variable(name, w));
  }

  private formatSession(fmt: string, s: Session): string {
    return expand(fmt, (name) => this.sessionVariable(name, s));
  }

  private sessionVariable(name: string, s: Session): string | undefined {
    if (name === 'session_name') return s.name;
    if (name === 'session_id') return `$${String(s.id)}`;
    if (name === 'session_windows') return String(s.windows.length);
    if (name === 'session_created') return String(s.created);
    if (name.startsWith('@')) return s.options.get(name) ?? this.globalOptions.get(name);
    return undefined;
  }

  private variable(name: string, w: Window): string | undefined {
    const p = w.pane;
    switch (name) {
      case 'window_id':
        return `@${String(w.id)}`;
      case 'window_index':
        return String(w.index);
      case 'window_name':
        return this.nameOf(w);
      case 'window_activity':
        return String(p.activity);
      case 'window_width':
      case 'pane_width':
        return String(p.term.cols);
      case 'window_height':
      case 'pane_height':
        return String(p.term.rows);
      case 'pane_id':
        return `%${String(p.id)}`;
      case 'pane_index':
        return '0';
      case 'pane_pid':
        return String(p.pty.pid);
      case 'pane_dead':
        return p.exited ? '1' : '0';
      case 'pane_current_command':
        return this.paneCommand(p);
      case 'pane_current_path':
        return p.cwd;
      default:
        if (name.startsWith('@')) return w.options.get(name) ?? this.sessionVariable(name, w.session);
        return this.sessionVariable(name, w.session);
    }
  }
}

const execFileP = promisify(execFile);

export interface ProcessRow {
  pid: number;
  ppid: number;
}

export function descendants(table: ProcessRow[], root: number): number[] {
  const children = new Map<number, number[]>();
  for (const r of table) children.set(r.ppid, [...(children.get(r.ppid) ?? []), r.pid]);
  const out: number[] = [];
  const todo = [root];
  const seen = new Set([root]);
  while (todo.length > 0) {
    for (const c of children.get(todo.pop() ?? -1) ?? [])
      if (!seen.has(c)) {
        seen.add(c);
        out.push(c);
        todo.push(c);
      }
  }
  return out;
}

async function psTable(): Promise<ProcessRow[]> {
  const { stdout } = await execFileP('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 2000 });
  return stdout
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r): r is [number, number] => r.length === 2 && r.every((n) => Number.isInteger(n) && n > 0))
    .map(([pid, ppid]) => ({ pid, ppid }));
}

const now = (): number => Math.floor(Date.now() / 1000);
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const quote = (v: string): string => (/^[\w./:@%-]+$/.test(v) ? v : `"${v.replaceAll(/["\\$]/g, String.raw`\$&`)}"`);

function clampSize(cols: number, rows: number): { cols: number; rows: number } | null {
  if (!Number.isFinite(cols) || !Number.isFinite(rows)) return null;
  return { cols: Math.max(2, Math.min(1000, Math.floor(cols))), rows: Math.max(2, Math.min(1000, Math.floor(rows))) };
}

function lineArg(v: string | undefined, dash: number): number | undefined {
  if (v === undefined) return undefined;
  if (v === '-') return dash;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new Error(`bad line number: ${v}`);
  return n;
}

function currentCommand(p: Pane): string {
  try {
    return p.pty.process.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
  } catch {
    return '';
  }
}

function flush(term: HeadlessTerminal): Promise<void> {
  return new Promise((resolve) => {
    try {
      term.write('', resolve);
    } catch {
      resolve();
    }
  });
}

function windowsBuild(): number {
  return Number(/^\d+\.\d+\.(\d+)/.exec(os.release())?.[1] ?? 0);
}
