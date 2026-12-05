import path from 'node:path';

export const COMMANDS = [
  'open',
  'web',
  'start',
  'stop',
  'restart',
  'status',
  'doctor',
  'perf',
  'setup',
  'always-on',
  'adopt',
  'attach',
  'tui',
  'services',
  'run-task',
] as const;
export type Command = (typeof COMMANDS)[number];

export const USAGE = `thoth: open Thoth (the web panel over the session "cc").
  thoth          open the panel (Windows: an app window of Edge; else the default browser)
  thoth web      start the server if needed and open the panel window
  thoth start    start the server if needed (no window)
  thoth stop     stop the server (Claude sessions keep running)
  thoth restart  restart the server
  thoth status   show server and session status
  thoth attach   plain terminal view of the sessions (same as: thoth tui)
  thoth services install|uninstall|status   keep server + brain running (Windows: the tasks ThothServer
                 and ThothBrain start them at logon)
  thoth doctor [--json]   explain common faults with the exact fix
  thoth perf [--json]     the server's perf trace: slowest endpoints and the newest slow events
  thoth setup [--hub <cloud brain>] [--join <code>] [--connect <ccbrain://link>] [--name <name>] [--wait <s>]
  thoth always-on [--undo] [--status]   keep this computer on (a setting of this computer)
  thoth adopt [<session id>]   move the Claude Code, Codex or oh-my-pi session of this terminal into the panel`;

export function parseCommand(argv: readonly string[]): { cmd: Command; args: string[] } | null {
  const first = argv[0] ?? 'open';
  const cmd = COMMANDS.find((c) => c === first);
  return cmd === undefined ? null : { cmd, args: argv.slice(1) };
}

export function listenerFromNetstat(out: string, port: number): number | null {
  for (const line of out.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 5 || f[0]?.toUpperCase() !== 'TCP') continue;
    const local = f[1] ?? '';
    const foreign = f[2] ?? '';
    if (!local.endsWith(`:${String(port)}`)) continue;
    if (foreign !== '0.0.0.0:0' && foreign !== '[::]:0') continue;
    const pid = Number(f[f.length - 1]);
    if (Number.isInteger(pid) && pid > 0) return pid;
  }
  return null;
}

export function winTool(env: NodeJS.ProcessEnv, exe: string): string {
  const root = (env['SystemRoot'] ?? '') || 'C:\\Windows';
  const sub = exe === 'powershell.exe' ? ['System32', 'WindowsPowerShell', 'v1.0'] : ['System32'];
  return path.win32.join(root, ...sub, exe);
}

export function isOurServer(cmdline: string, appDir: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return cmdline.includes(path.posix.join(appDir, 'server.ts'));
  const norm = (s: string): string => s.replaceAll('/', '\\').toLowerCase();
  return norm(cmdline).includes(norm(path.win32.join(appDir, 'server.ts')));
}

export interface Launch {
  cmd: string;
  args: string[];
}

export function windowCommand(
  url: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  exists: (file: string) => boolean,
): Launch {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env['ProgramFiles'], env['LOCALAPPDATA']].filter(
      (r): r is string => (r ?? '') !== '',
    );
    const browsers = [
      ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
      ['Google', 'Chrome', 'Application', 'chrome.exe'],
    ];
    for (const b of browsers)
      for (const r of roots) {
        const exe = path.win32.join(r, ...b);
        if (exists(exe)) return { cmd: exe, args: [`--app=${url}`, '--window-size=1400,880'] };
      }
    return { cmd: winTool(env, 'rundll32.exe'), args: ['url.dll,FileProtocolHandler', url] };
  }
  if (platform === 'darwin') return { cmd: 'open', args: [url] };
  return { cmd: 'xdg-open', args: [url] };
}

export function headless(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  if ((env['SSH_CONNECTION'] ?? '') !== '' || (env['SSH_CLIENT'] ?? '') !== '') return true;
  if (platform === 'win32' || platform === 'darwin') return false;
  return (env['DISPLAY'] ?? '') === '' && (env['WAYLAND_DISPLAY'] ?? '') === '';
}

export function addressLines(url: string, port: number, user: string, host: string): string[] {
  return [
    `The panel is running at ${url}`,
    'This machine has no desktop. To open it from your laptop:',
    `    ssh -N -L ${String(port)}:127.0.0.1:${String(port)} ${user}@${host}`,
    `  then open ${url} in the laptop's browser.`,
  ];
}

export const STATUS_FORMAT = '  #{window_name}: #{pane_current_command} in #{pane_current_path}';

export function muxCommand(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  appDir: string,
  node: string,
  exists: (file: string) => boolean,
): Launch | null {
  const useMux = platform === 'win32' || env['CC_PANEL_MUX'] === '1';
  if (!useMux) return { cmd: 'tmux', args: [] };
  const cli = path.join(appDir, 'lib', 'mux', 'cli.ts');
  return exists(cli) ? { cmd: node, args: [cli] } : null;
}

export interface Proc {
  pid: number;
  ppid: number;
  name: string;
}

export function findAgent(
  procs: readonly Proc[],
  start: number,
  agents: readonly { id: string; bin: string }[],
): { agent: string; pid: number } | null {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  let pid = start;
  for (let i = 0; i < 8 && pid > 1; i++) {
    const p = byPid.get(pid);
    if (!p) return null;
    const base = path.win32
      .basename(p.name)
      .replace(/\.exe$/i, '')
      .toLowerCase();
    const agent = agents.find((a) => a.bin === base);
    if (agent) return { agent: agent.id, pid };
    if (p.ppid === pid) return null;
    pid = p.ppid;
  }
  return null;
}

export function parseProcs(out: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^"?(\d+)"?,"?(\d+)"?,"?([^"]*)"?$/.exec(line.trim());
    if (m) procs.push({ pid: Number(m[1]), ppid: Number(m[2]), name: m[3] ?? '' });
  }
  return procs;
}

export interface DoctorRow {
  id: string;
  ok: boolean;
  detail: string;
  fix: string;
}

export function doctorText(checks: readonly DoctorRow[]): string[] {
  const out = ['Thoth doctor'];
  for (const c of checks) {
    if (c.ok) out.push(`  ok    ${c.detail}`);
    else out.push(`  FAIL  ${c.detail}`, `        Fix:   ${c.fix}`);
  }
  const bad = checks.filter((c) => !c.ok).length;
  out.push('', bad === 0 ? 'All good.' : `${String(bad)} problem(s) found.`);
  return out;
}
