import { type ChildProcess, execFile, spawn } from 'node:child_process';
import path from 'node:path';

export function msysPsPath(bashExe: string): string {
  const w = path.win32;
  const dir = w.dirname(bashExe);
  if (w.basename(dir).toLowerCase() === 'bin' && w.basename(w.dirname(dir)).toLowerCase() === 'usr')
    return w.join(dir, 'ps.exe');
  return w.join(w.dirname(dir), 'usr', 'bin', 'ps.exe');
}

export interface WinProcess {
  pid: number;
  ppid: number;
  name: string;
}

export interface MsysProcess {
  pid: number;
  ppid: number;
  pgid: number;
  winpid: number;
  tty: string;
  command: string;
}

export function commandName(image: string): string {
  return image
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .toLowerCase();
}

export function foreground(win: WinProcess[], msys: MsysProcess[], panePid: number): string {
  const mine = new Set([panePid, ...win.filter((p) => p.ppid === panePid).map((p) => p.pid)]);
  const shell = msys.find((p) => mine.has(p.winpid) && p.tty !== '?');
  if (!shell) return '';
  const leaders = msys.filter(
    (p) => p.tty === shell.tty && p.pid !== shell.pid && p.pgid !== shell.pgid && p.pid === p.pgid,
  );
  const newest = leaders.toSorted((a, b) => b.pid - a.pid)[0];
  return commandName((newest ?? shell).command);
}

export function parseWinTable(text: string): WinProcess[] {
  const out: WinProcess[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [pid, ppid, name] = line.split('\t');
    const row = { pid: Number(pid), ppid: Number(ppid), name: (name ?? '').trim() };
    if (Number.isInteger(row.pid) && row.pid > 0 && Number.isInteger(row.ppid) && row.name) out.push(row);
  }
  return out;
}

export function parseMsysPs(text: string): MsysProcess[] {
  const out: MsysProcess[] = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    const m = /^\s*[A-Z]?\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+\d+\s+\S+\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      winpid: Number(m[4]),
      tty: m[5] ?? '?',
      command: m[6] ?? '',
    });
  }
  return out;
}

const END = '__thoth_mux_end__';
const QUERY =
  'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name | ' +
  'ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.Name)" }; ' +
  `"${END}"`;
const MAX_AGE_MS = 1000;
const QUERY_MS = 10_000;
const FRESH_MS = 3000;

export interface Readers {
  msys: () => Promise<string | null>;
  win: () => Promise<string | null>;
  stop: () => void;
}

export class WinProcesses {
  private win: WinProcess[] = [];
  private msys: MsysProcess[] = [];
  private readAt = 0;
  private known = new Set<number>();
  private reading: { done: Promise<void>; withWindows: boolean } | null = null;
  private readonly readers: Readers;
  private readonly freshMs: number;

  constructor(readers: Readers, opts: { freshMs?: number } = {}) {
    this.readers = readers;
    this.freshMs = opts.freshMs ?? FRESH_MS;
  }

  name(panePid: number, fallback: string): string {
    return foreground(this.win, this.msys, panePid) || fallback;
  }

  async fresh(panePids: number[]): Promise<void> {
    const unknown = (): boolean => panePids.some((p) => !this.known.has(p));
    if (Date.now() - this.readAt <= MAX_AGE_MS && !unknown()) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.refresh(unknown()),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.freshMs);
      }),
    ]);
    clearTimeout(timer);
  }

  async refresh(withWindows: boolean): Promise<void> {
    const running = this.reading;
    if (running) {
      await running.done;
      if (!withWindows || running.withWindows) return;
      return this.refresh(true);
    }
    const done = (async () => {
      try {
        const [msysText, winText] = await Promise.all([
          this.readers.msys(),
          withWindows ? this.readers.win() : Promise.resolve(null),
        ]);
        if (msysText !== null) this.msys = parseMsysPs(msysText);
        if (winText !== null) this.win = parseWinTable(winText);
        this.readAt = Date.now();
        this.known = new Set(this.win.filter((p) => foreground(this.win, this.msys, p.pid) !== '').map((p) => p.pid));
      } finally {
        this.reading = null;
      }
    })();
    this.reading = { done, withWindows };
    return done;
  }

  stop(): void {
    this.readers.stop();
  }
}

export interface ReaderDeps {
  spawn: (file: string, args: string[]) => ChildProcess;
  execFile: (file: string, args: string[], done: (err: Error | null, out: string) => void) => void;
}
const realDeps: ReaderDeps = {
  spawn: (file, args) => spawn(file, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }),
  execFile: (file, args, done) => {
    execFile(file, args, { timeout: QUERY_MS, windowsHide: true, encoding: 'utf8' }, (err, out) => {
      done(err, out);
    });
  },
};

export function winReaders(
  psExe: string,
  env: NodeJS.ProcessEnv = process.env,
  deps: ReaderDeps = realDeps,
  queryMs = QUERY_MS,
): Readers {
  const powershell = path.win32.join(
    env['SystemRoot'] ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  interface Helper {
    child: ChildProcess;
    buffer: string;
    pending: ((text: string | null) => void) | null;
  }
  let current: Helper | null = null;
  const stop = (): void => {
    const h = current;
    current = null;
    if (!h) return;
    const done = h.pending;
    h.pending = null;
    done?.(null);
    h.child.kill();
  };
  const helper = (): Helper => {
    if (current) return current;
    const child = deps.spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-']);
    child.unref();
    const h: Helper = { child, buffer: '', pending: null };
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      h.buffer += chunk;
      const at = h.buffer.indexOf(END);
      if (at < 0) return;
      const text = h.buffer.slice(0, at);
      h.buffer = h.buffer.slice(at + END.length);
      const done = h.pending;
      h.pending = null;
      done?.(text);
    });
    const gone = (): void => {
      if (current === h) current = null;
      const done = h.pending;
      h.pending = null;
      done?.(null);
    };
    child.on('exit', gone);
    child.on('error', gone);
    child.stdin?.on('error', gone);
    current = h;
    return h;
  };
  return {
    msys: () =>
      new Promise((resolve) => {
        deps.execFile(psExe, ['-l'], (err, out) => {
          resolve(err ? null : out);
        });
      }),
    win: () => {
      const h = helper();
      return new Promise((resolve) => {
        const timer = setTimeout(stop, queryMs);
        timer.unref();
        h.pending = (text) => {
          clearTimeout(timer);
          resolve(text);
        };
        h.child.stdin?.write(`${QUERY}\n`);
      });
    },
    stop,
  };
}
