import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface Proc {
  pid: number;
  ppid: number;
  name: string;
  start: number;
  args: string;
  tty: string;
  stat?: string;
}

const isWin = (platform: NodeJS.Platform = process.platform): boolean => platform === 'win32';

export const PS_ARGS = ['-A', '-o', 'pid=,ppid=,etime=,tty=,stat=,command='];

export function etimeSeconds(e: string): number {
  const p = e.split(/[-:]/).map(Number);
  const v = (i: number): number => p[i] ?? Number.NaN;
  if (e.includes('-')) return v(0) * 86_400 + v(1) * 3600 + v(2) * 60 + v(3);
  if (p.length === 3) return v(0) * 3600 + v(1) * 60 + v(2);
  return v(0) * 60 + v(1);
}

export function parsePs(text: string, now = Date.now()): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split('\n')) {
    const m = /^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line.trim());
    if (!m) continue;
    const secs = etimeSeconds(m[3] ?? '');
    const args = m[6] ?? '';
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      name: path.posix.basename(args.split(/\s+/)[0] ?? ''),
      start: Number.isFinite(secs) ? now - secs * 1000 : 0,
      args,
      tty: m[4] ?? '?',
      stat: m[5] ?? '',
    });
  }
  return out;
}

export const CIM_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'Get-CimInstance Win32_Process | ForEach-Object {',
  '  $s = 0; if ($_.CreationDate) { $s = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }',
  '  [pscustomobject]@{ p = $_.ProcessId; q = $_.ParentProcessId; n = $_.Name; s = $s; c = $_.CommandLine }',
  '} | ConvertTo-Json -Compress',
].join('\n');

export function powershellArgs(script: string): string[] {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ];
}

// eslint-disable-next-line no-control-regex
const flat = (v: string): string => v.replace(/[\u0000-\u001F\u007F]/g, ' ');

export function parseCim(json: string): Proc[] {
  let data: unknown;
  try {
    data = JSON.parse(json.trim() || '[]');
  } catch {
    return [];
  }
  const list = Array.isArray(data) ? data : [data];
  const out: Proc[] = [];
  for (const r of list) {
    if (r === null || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const pid = Number(o['p']),
      ppid = Number(o['q']);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    const s = Number(o['s']);
    out.push({
      pid,
      ppid,
      name: typeof o['n'] === 'string' ? flat(o['n']) : '',
      start: Number.isFinite(s) && s > 0 ? s : 0,
      args: typeof o['c'] === 'string' ? flat(o['c']) : '',
      tty: '?',
    });
  }
  return out;
}

export const WIN_CACHE_MS = 3000;
const CIM_TIMEOUT_MS = 15_000;
const PS_TIMEOUT_MS = 5000;

export function powershellExe(env: NodeJS.ProcessEnv = process.env): string {
  const root = env['SystemRoot'] ?? env['windir'] ?? 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export function cachedTable(
  query: () => Promise<Proc[] | null>,
  { maxAge = WIN_CACHE_MS, now = Date.now }: { maxAge?: number; now?: () => number } = {},
): { get: (o?: { fresh?: boolean }) => Promise<Proc[]>; peek: () => Proc[] } {
  let at = 0;
  let rows: Proc[] | null = null;
  let inflight: Promise<Proc[]> | null = null;
  const refresh = (): Promise<Proc[]> => {
    inflight ??= query()
      .catch(() => null)
      .then((r) => {
        if (r !== null) {
          rows = r;
          at = now();
        }
        inflight = null;
        return rows ?? [];
      });
    return inflight;
  };
  const freshTable = async (): Promise<Proc[]> => {
    if (inflight !== null) await inflight;
    return refresh();
  };
  const stale = (): boolean => now() - at > maxAge;
  return {
    get: async ({ fresh = false } = {}) => {
      if (fresh) return freshTable();
      if (rows === null) return refresh();
      if (stale()) void refresh();
      return rows;
    },
    peek: () => {
      if (rows === null || stale()) void refresh();
      return rows ?? [];
    },
  };
}

const winTable = cachedTable(
  () =>
    new Promise((resolve) => {
      execFile(
        powershellExe(),
        powershellArgs(CIM_SCRIPT),
        { encoding: 'utf8', timeout: CIM_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
        (e, out) => {
          resolve(e ? null : parseCim(out));
        },
      );
    }),
);

export async function procTable({ fresh = false }: { fresh?: boolean } = {}): Promise<Proc[]> {
  if (!isWin()) {
    return new Promise((resolve) => {
      execFile('ps', PS_ARGS, { encoding: 'utf8', timeout: PS_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, (e, out) => {
        resolve(e ? [] : parsePs(out));
      });
    });
  }
  return winTable.get({ fresh });
}

export function procTableSync(): Proc[] {
  if (!isWin()) {
    try {
      return parsePs(
        execFileSync('ps', PS_ARGS, { encoding: 'utf8', timeout: PS_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }),
      );
    } catch {
      return [];
    }
  }
  return winTable.peek();
}

export function psText(rows: Proc[], now = Date.now()): string {
  return rows
    .map((r) => {
      const secs = r.start > 0 ? Math.max(0, Math.round((now - r.start) / 1000)) : 0;
      return `${String(r.pid)} ${String(r.ppid)} ${String(secs)} ${r.tty || '?'} ${r.args || r.name}`;
    })
    .join('\n');
}

export const isStopped = (p: Pick<Proc, 'stat'>): boolean => p.stat?.startsWith('T') ?? false;

export function parentMap(rows: Proc[]): Map<string, string> {
  return new Map(rows.map((r) => [String(r.pid), String(r.ppid)]));
}

export function descendants(root: number, rows: Proc[]): number[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const kids = new Map<number, Proc[]>();
  for (const r of rows) {
    if (!(r.pid > 0) || r.pid === r.ppid) continue;
    kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r]);
  }
  const out: number[] = [];
  const todo = [root];
  for (let p = todo.pop(); p !== undefined; p = todo.pop()) {
    const parentStart = byPid.get(p)?.start ?? 0;
    for (const k of kids.get(p) ?? []) {
      if (parentStart > 0 && k.start > 0 && k.start < parentStart) continue;
      if (k.pid !== root && !out.includes(k.pid)) {
        out.push(k.pid);
        todo.push(k.pid);
      }
    }
  }
  return out;
}

export function inPanes(pid: string, panes: ReadonlySet<string>, parent: ReadonlyMap<string, string>): boolean {
  if (!parent.has(pid)) return true;
  let p: string | undefined = pid;
  for (let i = 0; i < 30 && p !== undefined && p !== '' && p !== '1'; i++) {
    if (panes.has(p)) return true;
    p = parent.get(p);
  }
  return false;
}

const LSOF_PLACES = ['/usr/sbin/lsof', '/usr/bin/lsof'];
let lsofFile: string | null = null;
const lsofBin = (): string => (lsofFile ??= LSOF_PLACES.find((f) => fs.existsSync(f)) ?? 'lsof');

export function openFiles(pid: number): string[] {
  if (isWin()) return [];
  try {
    const out = execFileSync(lsofBin(), ['-p', String(pid), '-Fn'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out
      .split('\n')
      .filter((l) => l.startsWith('n'))
      .map((l) => l.slice(1));
  } catch {
    return [];
  }
}

export function cwdOf(pid: number): string {
  if (isWin()) return '';
  try {
    const out = execFileSync(lsofBin(), ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const l = out.split('\n').find((x) => x.startsWith('n'));
    return l === undefined ? '' : l.slice(1);
  } catch {
    return '';
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function ancestors(pid: number, rows: Proc[]): number[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const out: number[] = [];
  for (let r = byPid.get(pid); r !== undefined && out.length < 64;) {
    const parent = byPid.get(r.ppid);
    if (
      parent === undefined ||
      parent.pid <= 0 ||
      parent.pid === parent.ppid ||
      out.includes(parent.pid) ||
      parent.pid === pid
    )
      break;
    if (parent.start > 0 && r.start > 0 && parent.start > r.start) break;
    out.push(parent.pid);
    r = parent;
  }
  return out;
}

export function ctrlScript(
  pid: number,
  { tree = [], parents = [] }: { tree?: number[]; parents?: number[] } = {},
): string {
  const ids = [pid, ...tree, ...parents];
  if (!ids.every((n) => Number.isInteger(n) && n > 0)) throw new Error(`bad pid in ${ids.join(',')}`);
  const list = (a: number[]): string => `@(${a.map(String).join(', ')})`;
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -TypeDefinition @'",
    'using System; using System.Runtime.InteropServices;',
    'public static class ThothCtrl {',
    '  public delegate bool Handler(uint ev);',
    '  static Handler keep = ev => true;',
    '  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();',
    '  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint pid);',
    '  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetConsoleCtrlHandler(Handler h, bool add);',
    '  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GenerateConsoleCtrlEvent(uint ev, uint group);',
    '  [DllImport("kernel32.dll", SetLastError = true)] static extern uint GetConsoleProcessList(uint[] ids, uint n);',
    '  public static void Ignore() { SetConsoleCtrlHandler(keep, true); }',
    '  public static uint[] Clients() { var a = new uint[256]; var n = GetConsoleProcessList(a, 256); var r = new uint[Math.Min(n, 256)]; Array.Copy(a, r, r.Length); return r; }',
    '}',
    "'@",
    `$target = ${String(pid)}`,
    `$tree = ${list([pid, ...tree])}`,
    `$parents = ${list(parents)}`,
    'function Gone { -not (Get-Process -Id $target -ErrorAction SilentlyContinue) }',
    'function WaitGone($ms) { $end = (Get-Date).AddMilliseconds($ms); while ((Get-Date) -lt $end) { if (Gone) { return $true }; Start-Sleep -Milliseconds 100 }; return (Gone) }',
    '[ThothCtrl]::Ignore()',
    '[ThothCtrl]::FreeConsole() | Out-Null',
    'if (-not [ThothCtrl]::AttachConsole([uint32]$target)) { exit 2 }',
    '$others = @([ThothCtrl]::Clients() | Where-Object { $_ -ne $PID -and $tree -notcontains $_ })',
    'if (@($others | Where-Object { $parents -notcontains $_ }).Count -gt 0) { exit 3 }',
    '$steps = @(@(0, 1500), @(0, 2500))',
    'if ($others.Count -eq 0) { $steps += ,@(1, 2500) }',
    'foreach ($step in $steps) {',
    '  [ThothCtrl]::GenerateConsoleCtrlEvent([uint32]$step[0], 0) | Out-Null',
    '  if (WaitGone $step[1]) { exit 0 }',
    '}',
    'exit 1',
  ].join('\n');
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitGone(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await sleep(200);
  }
  return !alive(pid);
}

export async function stopProcess(pid: number, { waitMs = 10_000 }: { waitMs?: number } = {}): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (!alive(pid)) return true;
  if (!isWin()) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      return !alive(pid);
    }
    return waitGone(pid, waitMs);
  }
  const started = Date.now();
  const left = (): number => waitMs - (Date.now() - started);
  const rows = await procTable({ fresh: true });
  if (rows.length === 0) {
    try {
      process.kill(pid);
    } catch {
      return !alive(pid);
    }
    return waitGone(pid, Math.max(1000, left()));
  }
  if (!rows.some((r) => r.pid === pid)) return !alive(pid);
  const script = ctrlScript(pid, { tree: descendants(pid, rows), parents: ancestors(pid, rows) });
  const code = await new Promise<number | null>((resolve) => {
    execFile(
      powershellExe(),
      powershellArgs(script),
      { timeout: Math.max(1000, left() - 2000), windowsHide: true },
      (e) => {
        resolve(e === null ? 0 : typeof e.code === 'number' ? e.code : null);
      },
    );
  });
  const sent = code !== 2 && code !== 3;
  if (sent && (await waitGone(pid, Math.min(2000, Math.max(0, left() - 1000))))) return true;
  try {
    process.kill(pid);
  } catch {
    return !alive(pid);
  }
  return waitGone(pid, Math.max(1000, left()));
}
