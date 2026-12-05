import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { instance } from '../lib/instance.ts';
import * as Agents from '../lib/agents/index.ts';
import * as C from '../lib/thoth_cli.ts';
import * as WS from '../lib/win_services.ts';
import * as W from '../lib/win_tasks.ts';

const APP_DIR = process.env['CC_PANEL_DIR'] ?? path.join(import.meta.dirname, '..');
const inst = instance();
const PORT = inst.port;
const URL_ = `http://127.0.0.1:${String(PORT)}`;
const LOG = path.join(inst.home, 'server.log');
const NODE = process.execPath;
const WIN = process.platform === 'win32';

function say(...lines: string[]): void {
  for (const l of lines) process.stdout.write(`${l}\n`);
}

async function up(): Promise<boolean> {
  try {
    const r = await fetch(`${URL_}/api/state`, { signal: AbortSignal.timeout(1000) });
    await r.body?.cancel();
    return r.ok;
  } catch {
    return false;
  }
}

async function waitFor(fn: () => Promise<boolean>, tries: number, ms: number): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, ms));
  }
  return false;
}

async function startServer(): Promise<void> {
  if (WIN && WS.installed()) {
    if (await WS.start('server')) return;
    say(`Server did not start. See ${LOG}`);
    process.exit(1);
  }
  if (await up()) return;
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  const log = fs.openSync(LOG, 'a');
  const child = spawn(NODE, [path.join(APP_DIR, 'server.ts')], {
    cwd: APP_DIR,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  fs.closeSync(log);
  if (await waitFor(up, 50, 100)) return;
  say(`Server did not start. See ${LOG}`);
  process.exit(1);
}

function run(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { cwd: APP_DIR, encoding: 'utf8', timeout: 10_000, windowsHide: true });
  return r.status === 0 ? r.stdout : '';
}

function serverPid(): number | null {
  if (!WIN) {
    const p = Number(run('lsof', ['-ti', `tcp:${String(PORT)}`, '-sTCP:LISTEN']).split('\n')[0]);
    if (!(Number.isInteger(p) && p > 0)) return null;
    return C.isOurServer(run('ps', ['-o', 'command=', '-p', String(p)]), APP_DIR, process.platform) ? p : null;
  }
  const pid = C.listenerFromNetstat(run(C.winTool(process.env, 'netstat.exe'), ['-ano', '-p', 'TCP']), PORT);
  if (pid === null) return null;
  const line = run(C.winTool(process.env, 'powershell.exe'), [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `(Get-CimInstance Win32_Process -Filter "ProcessId=${String(pid)}").CommandLine`,
  ]);
  return C.isOurServer(line, APP_DIR, process.platform) ? pid : null;
}

function stopServer(): void {
  const p = serverPid();
  if (p === null) return;
  try {
    process.kill(p);
  } catch {}
}

async function stopOrSay(): Promise<void> {
  if (WIN && WS.installed()) await WS.stop('server');
  else stopServer();
  if (await waitFor(async () => !(await up()), 25, 200)) return;
  say(`thoth: the server on ${URL_} did not stop (it is not this copy's server.ts, or it could not be ended).`);
  process.exit(1);
}

function openWindow(): void {
  if ((process.env['CC_PANEL_NO_OPEN'] ?? '') !== '') {
    say(`The panel is running at ${URL_}`);
    return;
  }
  if (C.headless(process.platform, process.env)) {
    say(...C.addressLines(URL_, PORT, os.userInfo().username, os.hostname()));
    return;
  }
  const w = C.windowCommand(URL_, process.platform, process.env, (f) => fs.existsSync(f));
  const child = spawn(w.cmd, w.args, { cwd: APP_DIR, detached: true, stdio: 'ignore' });
  child.on('error', () => {
    say(`The panel is running at ${URL_}`);
  });
  child.unref();
}

function mux(): C.Launch | null {
  return C.muxCommand(process.platform, process.env, APP_DIR, NODE, (f) => fs.existsSync(f));
}

async function status(): Promise<void> {
  say((await up()) ? `server: running on ${URL_}` : 'server: stopped');
  const m = mux();
  const r = m
    ? spawnSync(m.cmd, [...m.args, ...inst.tmuxArgs, 'list-windows', '-t', 'cc', '-F', C.STATUS_FORMAT], {
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
      })
    : null;
  if (!m) say('  sessions: thoth-mux is not in this copy of Thoth yet');
  else if (r?.status === 0) process.stdout.write(r.stdout);
  else say('  no tmux session');
}

function attach(): never {
  const m = mux();
  if (!m) {
    say('thoth attach: the session view (thoth-mux) is not in this copy of Thoth yet. Use the panel: thoth');
    process.exit(1);
  }
  const r = spawnSync(m.cmd, [...m.args, ...inst.tmuxArgs, 'attach', '-t', 'cc'], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

function node(script: string, args: string[]): never {
  const r = spawnSync(NODE, [path.join(APP_DIR, script), ...args], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

function processes(): C.Proc[] {
  if (!WIN) {
    return run('ps', ['-axo', 'pid=,ppid=,comm='])
      .split('\n')
      .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), name: path.basename(m[3] ?? '') }));
  }
  return C.parseProcs(
    run(C.winTool(process.env, 'powershell.exe'), [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId),$($_.Name)" }',
    ]),
  );
}

async function adopt(given: string): Promise<void> {
  const found = C.findAgent(processes(), process.pid, Agents.providers());
  if (!found) {
    const names = Agents.providers().map((p) => p.name);
    say(`thoth adopt: run this from inside ${names.join(', ')} (Claude Code: type /panel; others: type !thoth adopt)`);
    process.exit(1);
  }
  const prov = Agents.provider(found.agent);
  let sid = given;
  if (sid === '' && prov.sessionEnv) sid = process.env[prov.sessionEnv] ?? '';
  if (sid === '') {
    say(
      prov.sessionEnv
        ? `thoth adopt: no session id (${prov.sessionEnv} is not set)`
        : `thoth adopt: the session of this ${prov.short} cannot be told here; run: thoth adopt <session id>`,
    );
    process.exit(1);
  }
  await startServer();
  let resp = '';
  let id = '';
  try {
    const r = await fetch(`${URL_}/api/adopt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: URL_ },
      body: JSON.stringify({ sid, agent: found.agent, folder: process.cwd(), pid: found.pid }),
      signal: AbortSignal.timeout(10_000),
    });
    resp = await r.text();
    const j = JSON.parse(resp) as { id?: unknown };
    id = typeof j.id === 'string' ? j.id : '';
  } catch {}
  if (id === '') {
    say(`thoth adopt failed: ${resp}`);
    process.exit(1);
  }
  openWindow();
  if (resp.includes('"already":true')) {
    say('This session is already in Thoth.');
    return;
  }
  const who = prov.short;
  say(`Moving this session to Thoth. This terminal's ${who} will exit now; the conversation continues in the panel.`);
  const killer = spawn(NODE, ['-e', `setTimeout(()=>{try{process.kill(${String(found.pid)})}catch{}},1000)`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  killer.unref();
}

async function doctor(args: string[]): Promise<never> {
  if (args[0] === '--json') node('scripts/thoth_setup.ts', ['doctor-json']);
  const r = spawnSync(NODE, [path.join(APP_DIR, 'scripts', 'thoth_setup.ts'), 'doctor-json'], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  let checks: C.DoctorRow[] = [];
  try {
    checks = (JSON.parse(r.stdout) as { checks: C.DoctorRow[] }).checks;
  } catch {
    say(`thoth doctor: the checks did not run. ${r.stderr.trim()}`);
    process.exit(1);
  }
  if (WIN) checks = [...W.windowsChecks(await WS.facts()), ...checks];
  say(...C.doctorText(checks));
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}

async function services(sub: string): Promise<never> {
  if (!WIN) {
    const r = spawnSync(path.join(APP_DIR, 'scripts', 'services.sh'), [sub], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
  }
  if (sub === 'install') process.exit(await WS.install());
  if (sub === 'uninstall') process.exit(await WS.uninstall());
  if (sub === 'status') {
    await WS.status();
    process.exit(0);
  }
  say('usage: thoth services install|uninstall|status');
  process.exit(1);
}

async function main(): Promise<void> {
  const p = C.parseCommand(process.argv.slice(2));
  if (!p) {
    say(C.USAGE);
    process.exit(1);
  }
  switch (p.cmd) {
    case 'open':
    case 'web':
      await startServer();
      openWindow();
      return;
    case 'start':
      await startServer();
      if (WIN && WS.installed() && !(await WS.start('brain')))
        say('brain: did not start (read %USERPROFILE%\\.config\\cc-brain\\brain.log, or run: thoth doctor)');
      say(`server: running on ${URL_}`);
      return;
    case 'stop':
      await stopOrSay();
      say(`Server stopped. Claude sessions are still running in ${WIN ? 'thoth-mux' : 'tmux'}.`);
      return;
    case 'restart':
      await stopOrSay();
      await startServer();
      say('Server restarted.');
      return;
    case 'status':
      await status();
      return;
    case 'attach':
    case 'tui':
      return attach();
    case 'doctor':
      return await doctor(p.args);
    case 'setup':
      return node('scripts/thoth_setup.ts', ['setup', ...p.args]);
    case 'always-on':
      return node('scripts/always-on.ts', p.args);
    case 'perf':
      return node('scripts/perf.ts', p.args);
    case 'services':
      return await services(p.args[0] ?? 'status');
    case 'run-task': {
      const svc = W.SERVICES.find((x) => x === p.args[0]);
      if (!WIN || svc === undefined) {
        say('usage: thoth run-task server|brain   (Windows: the program of the tasks ThothServer and ThothBrain)');
        process.exit(1);
      }
      WS.runTask(svc);
      return;
    }
    case 'adopt':
      await adopt(p.args[0] ?? '');
      return;
  }
}

await main();
