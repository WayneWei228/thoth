import fs from 'node:fs';
import path from 'node:path';

export type Service = 'server' | 'brain';
export const SERVICES: readonly Service[] = ['server', 'brain'];
export const TASK: Record<Service, string> = { server: 'ThothServer', brain: 'ThothBrain' };
export const RESTART_SECS = 3;
export const QUICK_END_SECS = 10;
export const MAX_RESTART_SECS = 300;

export function restartDelay(ranSecs: number, lastDelay: number): number {
  if (ranSecs >= QUICK_END_SECS) return RESTART_SECS;
  return Math.min(Math.max(lastDelay * 2, RESTART_SECS), MAX_RESTART_SECS);
}

function xmlText(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export function winQuote(a: string): string {
  if (a !== '' && !/[\s"]/.test(a)) return a;
  let out = '"';
  let slashes = 0;
  for (const ch of a) {
    if (ch === '\\') {
      slashes++;
      continue;
    }
    out += ch === '"' ? '\\'.repeat(slashes * 2 + 1) + '"' : '\\'.repeat(slashes) + ch;
    slashes = 0;
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`;
}

export interface TaskSpec {
  service: Service;
  user: string;
  node: string;
  appDir: string;
  conhost: string;
}

export function taskAction(t: TaskSpec): { command: string; args: string } {
  const script = path.win32.join(t.appDir, 'bin', 'thoth.ts');
  return { command: t.conhost, args: ['--headless', t.node, script, 'run-task', t.service].map(winQuote).join(' ') };
}

export function taskXml(t: TaskSpec): string {
  const a = taskAction(t);
  const user = xmlText(t.user);
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Thoth ${t.service === 'server' ? 'panel server' : 'brain'}: starts at logon (thoth services install)</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${user}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlText(a.command)}</Command>
      <Arguments>${xmlText(a.args)}</Arguments>
      <WorkingDirectory>${xmlText(t.appDir)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

export const schtasks = {
  create: (s: Service, xmlFile: string): string[] => ['/create', '/tn', TASK[s], '/xml', xmlFile, '/f'],
  run: (s: Service): string[] => ['/run', '/tn', TASK[s]],
  end: (s: Service): string[] => ['/end', '/tn', TASK[s]],
  remove: (s: Service): string[] => ['/delete', '/tn', TASK[s], '/f'],
  query: (s: Service): string[] => ['/query', '/tn', TASK[s], '/fo', 'csv', '/nh'],
};

export function taskStatus(out: string, s: Service): string | null {
  for (const line of out.split(/\r?\n/)) {
    const cols = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? '');
    if (cols.length >= 3 && cols[0]?.replace(/^\\/, '') === TASK[s]) return cols[2] ?? '';
  }
  return null;
}

export function program(
  s: Service,
  o: { node: string; python: string[]; appDir: string; panelHome: string; brainHome: string },
): { cmd: string; args: string[]; log: string } {
  if (s === 'server')
    return {
      cmd: o.node,
      args: [path.win32.join(o.appDir, 'server.ts')],
      log: path.win32.join(o.panelHome, 'server.log'),
    };
  const [py = 'python', ...pre] = o.python;
  return {
    cmd: py,
    args: [...pre, '-I', path.win32.join(o.appDir, 'brain', 'brain.py'), 'serve'],
    log: path.win32.join(o.brainHome, 'brain.log'),
  };
}

export function gitBashCandidates(env: NodeJS.ProcessEnv, gitOnPath: string | null): string[] {
  const out: string[] = [];
  const own = env['CLAUDE_CODE_GIT_BASH_PATH'] ?? '';
  if (own !== '') out.push(own);
  for (const root of [env['ProgramFiles'], env['ProgramW6432'], env['ProgramFiles(x86)']])
    if ((root ?? '') !== '') out.push(path.win32.join(root ?? '', 'Git', 'bin', 'bash.exe'));
  if ((env['LOCALAPPDATA'] ?? '') !== '')
    out.push(path.win32.join(env['LOCALAPPDATA'] ?? '', 'Programs', 'Git', 'bin', 'bash.exe'));
  if (gitOnPath !== null)
    out.push(path.win32.join(path.win32.dirname(path.win32.dirname(gitOnPath)), 'bin', 'bash.exe'));
  return [...new Set(out)];
}

export type Runner = (cmd: string, args: string[]) => string | null;

export function bundledPython(env: NodeJS.ProcessEnv): string | null {
  const home = env['USERPROFILE'];
  return home === undefined || home === ''
    ? null
    : path.win32.join(home, '.local', 'share', 'claude-panel', 'python', 'python.exe');
}

export function resolveCandidate(
  name: string,
  where: (name: string) => string | null,
  exists: (file: string) => boolean = fs.existsSync,
): string | null {
  if (path.win32.isAbsolute(name)) return exists(name) ? name : null;
  return where(name);
}

export function findPythonWith(run: Runner, bundled: string | null = null): { cmd: string[]; version: string } | null {
  for (const c of [['py', '-3'], ['python'], ['python3'], ...(bundled === null ? [] : [[bundled]])]) {
    const [exe = '', ...pre] = c;
    const out = run(exe, [...pre, '--version']);
    const minor = /^Python 3\.(\d+)/.exec(out ?? '')?.[1];
    if (out !== null && minor !== undefined && Number(minor) >= 9) return { cmd: c, version: out.trim() };
  }
  return null;
}

export interface SetupProbe {
  which: (cmd: string) => string | null;
  run: Runner;
  exists: (file: string) => boolean;
}

export function setupRows(
  env: NodeJS.ProcessEnv,
  p: SetupProbe,
): { id: string; title: string; ok: boolean; cause: string; fix: string }[] {
  const bash = gitBashCandidates(env, p.which('git')).find((f) => p.exists(f));
  const py = findPythonWith(p.run, bundledPython(env));
  return [
    {
      id: 'git_bash',
      title: 'Git Bash (runs the sessions)',
      ok: bash !== undefined,
      cause: bash === undefined ? 'Git for Windows is missing, so the panel cannot run Claude sessions.' : '',
      fix:
        bash === undefined
          ? 'winget install --id Git.Git -e --source winget   (or https://git-scm.com/download/win)'
          : '',
    },
    {
      id: 'python3',
      title: 'Python 3 (runs the brain)',
      ok: py !== null,
      cause: py === null ? 'Python 3 is missing, so the brain cannot run.' : '',
      fix: py === null ? `run the install command again (its bundle brings Python 3): ${INSTALL_PS1_LINE}` : '',
    },
  ];
}

export function hasDesktop(tasklistOut: string): boolean {
  return tasklistOut.split(/\r?\n/).some((l) => l.trim().toLowerCase().startsWith('"explorer.exe"'));
}

export interface Supervisor {
  pid: number;
  orphan: boolean;
}

export function parseSupervisors(
  out: string | null,
  appDir: string,
  s: Service,
  alive: (pid: number) => boolean,
): Supervisor[] | null {
  if (out === null) return null;
  const script = path.win32.join(appDir, 'bin', 'thoth.ts').toLowerCase();
  const word = new RegExp(`\\brun-task\\s+${s}\\b`);
  const found: Supervisor[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [pid = '', ppid = '', cmd = ''] = line.split('\t');
    const c = cmd.toLowerCase();
    const n = Number(pid);
    if (c.includes(script) && word.test(c) && Number.isInteger(n) && n > 0)
      found.push({ pid: n, orphan: !alive(Number(ppid)) });
  }
  return found;
}

export function startPlan(sup: Supervisor[] | null, up: boolean): 'clear' | 'running' | 'wait' | 'run' {
  if (sup === null) return up ? 'running' : 'run';
  if (sup.some((x) => x.orphan)) return 'clear';
  if (sup.length === 0) return up ? 'clear' : 'run';
  return up ? 'running' : 'wait';
}

export function withFullPath(
  found: { cmd: string[]; version: string } | null,
  onPath: (name: string) => string | null,
): { cmd: string[]; version: string } | null {
  if (found === null) return null;
  const [name = '', ...rest] = found.cmd;
  const exe = onPath(name);
  return exe === null ? null : { cmd: [exe, ...rest], version: found.version };
}

export interface WinCheck {
  id: string;
  ok: boolean;
  detail: string;
  fix: string;
}

export interface WinFacts {
  nodeVersion: string;
  nodePath: string;
  gitBash: string | null;
  python: string[] | null;
  pythonVersion: string;
  tasks: Record<Service, string | null>;
  serverUp: boolean;
  brainUp: boolean;
  port: number;
  brainPort: number;
  portHolder: Record<Service, string | null>;
  logs: Record<Service, string>;
}

export const INSTALL_PS1_LINE = 'irm https://thoth.build/install.ps1 | iex';
const INSTALL = `run the install command again: ${INSTALL_PS1_LINE}`;

export function windowsChecks(f: WinFacts): WinCheck[] {
  const out: WinCheck[] = [];
  const [a = 0, b = 0] = f.nodeVersion.replace(/^v/, '').split('.').map(Number);
  const nodeOk = a > 22 || (a === 22 && b >= 18);
  out.push({
    id: 'node',
    ok: nodeOk,
    detail: nodeOk ? `Node.js ${f.nodeVersion} (${f.nodePath})` : `Node.js ${f.nodeVersion} is too old (22.18+ needed)`,
    fix: INSTALL,
  });
  out.push({
    id: 'git_bash',
    ok: f.gitBash !== null,
    detail: f.gitBash === null ? 'Git Bash not found (Git for Windows)' : `Git Bash (${f.gitBash})`,
    fix: 'install Git for Windows: winget install --id Git.Git -e --source winget   (or https://git-scm.com/download/win), then run thoth doctor again',
  });
  out.push({
    id: 'python',
    ok: f.python !== null,
    detail:
      f.python === null
        ? 'Python 3 not found (the brain is a Python program)'
        : `${f.pythonVersion} (${f.python.join(' ')})`,
    fix: `run the install command again (its bundle brings Python 3): ${INSTALL_PS1_LINE}`,
  });
  for (const s of SERVICES) {
    const st = f.tasks[s];
    out.push({
      id: `task_${s}`,
      ok: st !== null,
      detail: st === null ? `task ${TASK[s]} is not there (it starts the ${s} at logon)` : `task ${TASK[s]}: ${st}`,
      fix: 'thoth services install',
    });
  }
  for (const s of SERVICES) {
    const up = s === 'server' ? f.serverUp : f.brainUp;
    const port = s === 'server' ? f.port : f.brainPort;
    const holder = f.portHolder[s];
    const name = s === 'server' ? 'panel server' : 'brain';
    out.push({
      id: `${s}_port`,
      ok: up,
      detail: up
        ? `${name} answers on port ${String(port)}`
        : holder === null
          ? `${name} is not running (nothing listens on port ${String(port)})`
          : `${name} does not answer: port ${String(port)} is used by another program (${holder})`,
      fix:
        holder === null
          ? f.tasks[s] === null
            ? 'thoth services install   (starts it now and at every logon)'
            : `thoth start   (or read the log: ${f.logs[s]})`
          : `stop that program, then run: thoth start`,
    });
  }
  return out;
}
