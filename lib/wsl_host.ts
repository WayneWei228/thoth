export const WSL_OS = 'windows-wsl';

export function systemOs(platform: string, wsl: boolean): string {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  return wsl ? WSL_OS : 'linux';
}

export const TIMEOUT_MS = 5000;

const ps = (command: string): [string, string[]] => [
  'powershell.exe',
  ['-NoProfile', '-NonInteractive', '-Command', command],
];

export const AC_EVERY_MS = 2 * 60_000;

export const BATTERY_CMD = ps('Get-CimInstance Win32_Battery | ForEach-Object { $_.BatteryStatus }');

export function system32(systemRoot = process.env['SystemRoot']): string {
  return `${systemRoot ?? 'C:\\Windows'}\\System32`;
}

export function batteryCmd(native: boolean, systemRoot = process.env['SystemRoot']): [string, string[]] {
  if (!native) return BATTERY_CMD;
  const [, args] = BATTERY_CMD;
  return [`${system32(systemRoot)}\\WindowsPowerShell\\v1.0\\powershell.exe`, args];
}

export const BUILD_CMD = ps('[System.Environment]::OSVersion.Version.Build');

export const MIN_BUILD = 19_041;

const AC = new Set([2, 6, 7, 8, 9]);
const BATTERY = new Set([1, 4, 5]);

export function onAcFromBattery(out: string | null): boolean | null {
  if (out === null) return null;
  const codes = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .map(Number);
  if (codes.length === 0) return true;
  if (codes.some((c) => AC.has(c))) return true;
  if (codes.some((c) => BATTERY.has(c))) return false;
  return null;
}

export function buildFrom(out: string | null): number | null {
  const m = /^\s*(\d{4,6})\s*$/.exec(out ?? '');
  return m ? Number(m[1]) : null;
}

export const INTEROP_DIR = '/run/WSL';

export const WIN_DIRS = ['/mnt/c/Windows/System32', '/mnt/c/Windows/System32/WindowsPowerShell/v1.0', '/mnt/c/Windows'];

export const TASK_CMDLINE = 'thoth-keepalive\0infinity\0';

const RELAY = /^Relay\((\d+)\)$/;

export function interopFix(
  env: { WSL_INTEROP?: string | undefined; PATH?: string | undefined },
  sockets: string[],
  comm: (pid: number) => string | null,
  cmdline: (pid: number) => string | null,
  dirs: string[],
): { WSL_INTEROP?: string; PATH?: string } {
  const out: { WSL_INTEROP?: string; PATH?: string } = {};
  const pidOf = (name: string): number | null => {
    const m = /^(\d+)_interop$/.exec(name);
    return m ? Number(m[1]) : null;
  };
  const program = (pid: number | null): number | null => {
    const m = pid === null ? null : RELAY.exec(comm(pid) ?? '');
    return m ? Number(m[1]) : null;
  };
  const now = env.WSL_INTEROP ?? '';
  const nowName = now.startsWith(`${INTEROP_DIR}/`) ? now.slice(INTEROP_DIR.length + 1) : '';
  const live = sockets
    .map(pidOf)
    .filter((p): p is number => program(p) !== null)
    .sort((a, b) => a - b);
  const task = live.find((p) => cmdline(program(p) ?? 0) === TASK_CMDLINE);
  const keep = program(pidOf(nowName)) !== null;
  const pick = task ?? (keep ? undefined : live[0]);
  const want = pick === undefined ? '' : `${INTEROP_DIR}/${String(pick)}_interop`;
  if (want !== '' && want !== now) out.WSL_INTEROP = want;
  const parts = (env.PATH ?? '').split(':').filter((p) => p !== '');
  const missing = dirs.filter((d) => !parts.includes(d));
  if (missing.length > 0) out.PATH = [...parts, ...missing].join(':');
  return out;
}

export interface InteropIo {
  readdir: (dir: string) => string[];
  read: (file: string) => string | null;
  exists: (file: string) => boolean;
  env: Record<string, string | undefined>;
  tmuxSet: (key: string, value: string) => void;
}

export function applyInteropFix(io: InteropIo): Record<string, string> {
  let names: string[];
  try {
    names = io.readdir(INTEROP_DIR);
  } catch {
    return {};
  }
  const proc = (pid: number, file: string): string | null => io.read(`/proc/${String(pid)}/${file}`);
  const fix = interopFix(
    io.env,
    names,
    (pid) => proc(pid, 'comm')?.trim() ?? null,
    (pid) => proc(pid, 'cmdline'),
    WIN_DIRS.filter((d) => io.exists(d)),
  );
  for (const [k, v] of Object.entries(fix)) {
    io.env[k] = v;
    io.tmuxSet(k, v);
  }
  return fix;
}

export function tmuxEnvArgs(env: { WSL_INTEROP?: string | undefined; PATH?: string | undefined }): string[] {
  const out: string[] = [];
  for (const k of ['WSL_INTEROP', 'PATH'] as const) {
    const v = env[k];
    if (v !== undefined && v !== '') out.push('-e', `${k}=${v}`);
  }
  return out;
}
