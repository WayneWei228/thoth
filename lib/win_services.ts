import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { instance } from './instance.ts';
import * as C from './thoth_cli.ts';
import * as W from './win_tasks.ts';

const APP_DIR = process.env['CC_PANEL_DIR'] ?? path.join(import.meta.dirname, '..');
const inst = instance();
const BRAIN_PORT = Number((process.env['CC_BRAIN_PORT'] ?? '') || 7879);
const BRAIN_HOME = (process.env['CC_BRAIN_DIR'] ?? '') || path.join(os.homedir(), '.config', 'cc-brain');
const PARENT_POLL_MS = 2000;

function say(...lines: string[]): void {
  for (const l of lines) process.stdout.write(`${l}\n`);
}

function run(cmd: string, args: string[], timeout = 15_000): string | null {
  const r = spawnSync(cmd, args, { cwd: APP_DIR, encoding: 'utf8', timeout, windowsHide: true });
  return r.status === 0 ? r.stdout : null;
}

const schtasksExe = (): string => C.winTool(process.env, 'schtasks.exe');

async function answers(url: string, want?: string): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
    const body = await r.text();
    return r.ok && (want === undefined || body.includes(want));
  } catch {
    return false;
  }
}
export const serverUp = (): Promise<boolean> => answers(`http://127.0.0.1:${String(inst.port)}/api/state`);
export const brainUp = (): Promise<boolean> => answers(`http://127.0.0.1:${String(BRAIN_PORT)}/api/health`, '"ok"');

async function waitFor(fn: () => Promise<boolean>, tries: number, ms: number): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, ms));
  }
  return false;
}

export function taskStatus(s: W.Service): string | null {
  return W.taskStatus(run(schtasksExe(), W.schtasks.query(s)) ?? '', s);
}
export const installed = (): boolean => taskStatus('server') !== null;

function onPath(cmd: string): string | null {
  const exe = (run(C.winTool(process.env, 'where.exe'), [`$PATH:${cmd}`]) ?? '').split(/\r?\n/)[0]?.trim() ?? '';
  return exe === '' ? null : exe;
}

export function findPython(): { cmd: string[]; version: string } | null {
  const where = (n: string): string | null => W.resolveCandidate(n, onPath);
  const found = W.findPythonWith((cmd, args) => {
    const exe = where(cmd);
    return exe === null ? null : run(exe, args, 10_000);
  }, W.bundledPython(process.env));
  return W.withFullPath(found, where);
}

export function findGitBash(): string | null {
  const git = (run(C.winTool(process.env, 'where.exe'), ['$PATH:git.exe']) ?? '').split(/\r?\n/)[0] ?? '';
  return W.gitBashCandidates(process.env, git === '' ? null : git).find((f) => fs.existsSync(f)) ?? null;
}

function commandLine(pid: number): string {
  return (
    run(C.winTool(process.env, 'powershell.exe'), [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${String(pid)}").CommandLine`,
    ]) ?? ''
  ).trim();
}

function listener(port: number): number | null {
  return C.listenerFromNetstat(run(C.winTool(process.env, 'netstat.exe'), ['-ano', '-p', 'TCP']) ?? '', port);
}

function supervisors(s: W.Service): W.Supervisor[] | null {
  const out = run(C.winTool(process.env, 'powershell.exe'), [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CommandLine)" }',
  ]);
  return W.parseSupervisors(out, APP_DIR, s, alive);
}

function alive(pid: number): boolean {
  if (!(Number.isInteger(pid) && pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function kill(pid: number): void {
  try {
    process.kill(pid);
  } catch {}
}

export async function stop(s: W.Service): Promise<boolean> {
  run(schtasksExe(), W.schtasks.end(s));
  const up = s === 'server' ? serverUp : brainUp;
  const down = await waitFor(async () => !(await up()), 15, 300);
  const gone = await waitFor(() => Promise.resolve(supervisors(s)?.length === 0), 6, 500);
  if (down && gone) return true;
  for (const p of supervisors(s) ?? []) kill(p.pid);
  const port = s === 'server' ? inst.port : BRAIN_PORT;
  const holder = listener(port);
  const ours =
    holder !== null &&
    (s === 'server'
      ? C.isOurServer(commandLine(holder), APP_DIR, 'win32')
      : commandLine(holder)
          .toLowerCase()
          .includes(path.win32.join(APP_DIR, 'brain', 'brain.py').toLowerCase()));
  if (holder !== null && ours) kill(holder);
  return waitFor(async () => !(await up()), 15, 300);
}

export async function start(s: W.Service): Promise<boolean> {
  const up = s === 'server' ? serverUp : brainUp;
  const plan = W.startPlan(supervisors(s), await up());
  if (plan === 'running') return true;
  if (plan === 'clear') await stop(s);
  if (plan === 'wait') {
    if (await waitFor(up, 5, 1000)) return true;
    await stop(s);
  }
  const started = (): Promise<boolean> => Promise.resolve((supervisors(s) ?? []).some((x) => !x.orphan));
  run(schtasksExe(), W.schtasks.run(s));
  if (!(await waitFor(started, 6, 500))) run(schtasksExe(), W.schtasks.run(s));
  return waitFor(up, 60, 500);
}

function ensureBrainDevices(): void {
  const f = path.join(BRAIN_HOME, 'devices.json');
  if (fs.existsSync(f)) return;
  fs.mkdirSync(BRAIN_HOME, { recursive: true });
  fs.writeFileSync(f, `${JSON.stringify([{ name: os.hostname().toLowerCase(), transport: 'local' }], null, 1)}\n`);
}

function user(): string {
  const who = (run(C.winTool(process.env, 'whoami.exe'), []) ?? '').trim();
  return who === '' ? os.userInfo().username : who;
}

function desktop(): boolean {
  const out = run(C.winTool(process.env, 'tasklist.exe'), [
    '/fi',
    'imagename eq explorer.exe',
    '/fi',
    `username eq ${user()}`,
    '/fo',
    'csv',
    '/nh',
  ]);
  return out === null || W.hasDesktop(out);
}

export async function install(): Promise<number> {
  if (findPython() === null)
    say(
      `Python 3 is missing, so the brain cannot run. Run the install command again (its bundle brings Python 3): ${W.INSTALL_PS1_LINE}`,
    );
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thoth-tasks-'));
  try {
    for (const s of W.SERVICES) {
      const xml = W.taskXml({
        service: s,
        user: user(),
        node: process.execPath,
        appDir: APP_DIR,
        conhost: C.winTool(process.env, 'conhost.exe'),
      });
      const file = path.join(tmp, `${s}.xml`);
      fs.writeFileSync(file, `\uFEFF${xml}`, 'utf16le');
      const r = spawnSync(schtasksExe(), W.schtasks.create(s, file), {
        cwd: APP_DIR,
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
      });
      if (r.status !== 0) {
        say(`Could not create the task ${W.TASK[s]}: ${(r.stderr || r.stdout).trim()}`);
        return 1;
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  say(`Created the tasks ${W.TASK.server} and ${W.TASK.brain}. They start at logon.`);
  fs.mkdirSync(inst.home, { recursive: true });
  ensureBrainDevices();
  for (const s of W.SERVICES) await stop(s);
  if (!desktop()) {
    say(
      'Nobody is logged on at the screen of this computer (this is a remote login), so the tasks start at the next logon at the screen.',
    );
    return 0;
  }
  const ok = (await start('server')) && (await start('brain'));
  if (ok) {
    say(`Server answers on http://127.0.0.1:${String(inst.port)} and brain on http://127.0.0.1:${String(BRAIN_PORT)}.`);
    return 0;
  }
  say('A service does not answer yet. Run: thoth doctor');
  return 1;
}

export async function uninstall(): Promise<number> {
  const still: W.Service[] = [];
  for (const s of W.SERVICES) {
    if (!(await stop(s))) still.push(s);
    run(schtasksExe(), W.schtasks.remove(s));
  }
  say('Services removed.');
  if (still.length === 0) return 0;
  say(`Still running: ${still.join(' and ')} (it could not be ended). Run: thoth doctor`);
  return 1;
}

export async function status(): Promise<void> {
  if (!installed()) say('services: not installed (thoth services install)');
  for (const s of W.SERVICES) say(`${W.TASK[s]}: ${taskStatus(s) ?? 'not there'}`);
  say(
    (await serverUp())
      ? `server: answers on port ${String(inst.port)}`
      : `server: no answer on port ${String(inst.port)}`,
  );
  say(
    (await brainUp())
      ? `brain: answers on port ${String(BRAIN_PORT)}`
      : `brain: no answer on port ${String(BRAIN_PORT)}`,
  );
}

export async function facts(): Promise<W.WinFacts> {
  const py = findPython();
  const [sUp, bUp] = await Promise.all([serverUp(), brainUp()]);
  const holder = (port: number, isUp: boolean): string | null => {
    if (isUp) return null;
    const p = listener(port);
    return p === null ? null : `pid ${String(p)}: ${commandLine(p).slice(0, 80)}`;
  };
  return {
    nodeVersion: process.versions.node,
    nodePath: process.execPath,
    gitBash: findGitBash(),
    python: py?.cmd ?? null,
    pythonVersion: py?.version ?? '',
    tasks: { server: taskStatus('server'), brain: taskStatus('brain') },
    serverUp: sUp,
    brainUp: bUp,
    port: inst.port,
    brainPort: BRAIN_PORT,
    portHolder: { server: holder(inst.port, sUp), brain: holder(BRAIN_PORT, bUp) },
    logs: { server: path.join(inst.home, 'server.log'), brain: path.join(BRAIN_HOME, 'brain.log') },
  };
}

export function runTask(s: W.Service): void {
  const py = s === 'brain' ? findPython() : null;
  if (s === 'brain') ensureBrainDevices();
  const p = W.program(s, {
    node: process.execPath,
    python: py?.cmd ?? ['python'],
    appDir: APP_DIR,
    panelHome: inst.home,
    brainHome: BRAIN_HOME,
  });
  fs.mkdirSync(path.dirname(p.log), { recursive: true });
  const env = { ...process.env, THOTH_TASK: W.TASK[s] };
  let child: ChildProcess | null = null;
  let stopping = false;
  let delay = 0;
  const begin = (): void => {
    const started = Date.now();
    const log = fs.openSync(p.log, 'a');
    fs.writeSync(
      log,
      `[${new Date().toISOString()}] ${W.TASK[s]}: starting (THOTH_TASK=${W.TASK[s]}) ${p.cmd} ${p.args.join(' ')}\n`,
    );
    child = spawn(p.cmd, p.args, { cwd: APP_DIR, env, stdio: ['ignore', log, log], windowsHide: true });
    fs.closeSync(log);
    let ended = false;
    const again = (): void => {
      if (ended) return;
      ended = true;
      child = null;
      delay = W.restartDelay((Date.now() - started) / 1000, delay);
      if (!stopping) setTimeout(begin, delay * 1000);
    };
    child.on('exit', again);
    child.on('error', again);
  };
  begin();
  const parent = process.ppid;
  setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch {
      stopping = true;
      child?.kill();
      process.exit(0);
    }
  }, PARENT_POLL_MS);
}
