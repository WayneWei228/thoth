import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { stripTypeScriptTypes } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';

import pty from 'node-pty';
import { WebSocketServer, type WebSocket } from 'ws';

import * as Attachments from './lib/attachments.ts';
import * as Brief from './lib/brief.ts';
import * as Closed from './lib/closed.ts';
import * as GitPlace from './lib/git_place.ts';
import * as Changes from './lib/changes.ts';
import * as Commands from './lib/commands.ts';
import { ChatRevisions, wasSent, wasSentFile, missingChatStatus, crossSite, TranscriptReads } from './lib/chat.ts';
import * as PhonePages from './lib/phone_pages.ts';
import * as Echoes from './lib/echoes.ts';
import * as Queue from './lib/queue.ts';
import * as Agents from './lib/agents/index.ts';
import { findBin } from './lib/agents/bin.ts';
import * as Failover from './lib/agents/failover.ts';
import { moved, orderAction, readOrder, writeOrder } from './lib/agents/order.ts';
import { failoverAsk, reroute } from './lib/agents/reroute.ts';
import { AgentQuotas } from './lib/agents/quotas.ts';
import type { AgentReport } from './lib/agents/report.ts';
import { AgentReports } from './lib/agents/reports.ts';
import type { AgentProvider, SessionChat, TranscriptReader } from './lib/agents/types.ts';
import { olderRead, toolRead } from './lib/agents/transcript.ts';
import type { TranscriptSession } from './lib/agents/transcript.ts';
import * as DiffView from './lib/diff_view.ts';
import * as SessionFile from './lib/session_file.ts';
import * as Copies from './lib/copies.ts';
import * as Desktop from './lib/desktop.ts';
import * as DevicePick from './lib/device_pick.ts';
import * as DeviceName from './lib/device_name.ts';
import * as CreateBrain from './lib/create_brain.ts';
import * as FirstDevice from './lib/first_device.ts';
import * as Devices from './lib/devices.ts';
import * as SettingsView from './lib/settings_view.ts';
import * as Speech from './lib/speech.ts';
import { FRAME_HEADERS } from './lib/frame_guard.ts';
import * as Joins from './lib/join_requests.ts';
import { BrainEvents } from './lib/brain_events.ts';
import { type outsideHolders, paneRunning, isBlocked, migrationPlan, adoptSid } from './lib/elsewhere.ts';
import * as Firewall from './lib/firewall.ts';
import { highlight } from './lib/highlight.ts';
import * as Fetch from './lib/fetch_result.ts';
import * as Heartbeat from './lib/heartbeat.ts';
import * as LocalAuth from './lib/local_auth.ts';
import * as WinHello from './lib/win_hello.ts';
import * as HookState from './lib/hookstate.ts';
import { instance as makeInstance, guardedFolder } from './lib/instance.ts';
import * as Backend from './lib/mux/backend.ts';
import * as Media from './lib/media.ts';
import * as Pairing from './lib/pairing.ts';
import { isTempFolder } from './lib/paths.ts';
import { pyArgs, python } from './lib/python.ts';
import * as PaneCwd from './lib/pane_cwd.ts';
import * as PaneModes from './lib/pane_modes.ts';
import * as StoppedAgent from './lib/stopped_agent.ts';
import * as Paste from './lib/paste.ts';
import * as Procs from './lib/procs.ts';
import * as DevicePush from './lib/device_push.ts';
import * as Leave from './lib/leave.ts';
import * as MachineId from './lib/machine_id.ts';
import * as Peer from './lib/peer.ts';
import * as PeerMux from './lib/peer_mux.ts';
import * as PeerTidy from './lib/peer_tidy.ts';
import * as Permissions from './lib/permissions.ts';
import * as PermNeed from './lib/permneed.ts';
import * as FolderAccess from './lib/folder_access.ts';
import { forkInWindow } from './lib/fork_wait.ts';
import * as ForkParents from './lib/fork_parents.ts';
import * as FileSearch from './lib/file_search.ts';
import * as RelayConfig from './lib/relay_client.ts';
import * as PhonePush from './lib/phone_push.ts';
import * as Remote from './lib/remote.ts';
import * as Once from './lib/once.ts';
import * as RemoteNew from './lib/remote_new.ts';
import { createRemoteListeners } from './lib/remote_listen.ts';
import * as Restore from './lib/restore.ts';
import * as TccMove from './lib/tcc_move.ts';
import * as SelfUpdate from './lib/self_update.ts';
import * as UpdateJobs from './lib/update_jobs.ts';
import * as AppBuild from './lib/app_build.ts';
import { isWsl } from './lib/wsl.ts';
import * as router from './lib/router.ts';
import { ANSI, draftText, type MenuOption } from './lib/screen.ts';
import { isSid } from './lib/sid.ts';
import * as Asks from './lib/asks.ts';
import * as Choose from './lib/choose.ts';
import * as Setup from './lib/setup.ts';
import * as SetupFix from './lib/setup_fix.ts';
import * as SetupOutside from './lib/setup_outside.ts';
import * as SetupPrompt from './lib/setup_prompt.ts';
import * as ThothSetup from './lib/thoth_setup.ts';
import * as SetupJoin from './lib/setup_join.ts';
import * as Thumb from './lib/thumb.ts';
import * as Tidy from './lib/tidy.ts';
import * as Trust from './lib/trust.ts';
import * as LocalNew from './lib/local_new.ts';
import * as LogTime from './lib/log_time.ts';
import * as Perf from './lib/perf.ts';
import * as PollGate from './lib/poll_gate.ts';
import { answerFailure, requestUrl } from './lib/request_url.ts';
import * as StaticCache from './lib/static_cache.ts';
import * as TidyJobs from './lib/tidy_jobs.ts';
import * as WindowTarget from './lib/window_target.ts';
import * as ModeKeys from './lib/mode_keys.ts';
import * as AskMulti from './lib/ask_multi.ts';
import * as WslHost from './lib/wsl_host.ts';

const ROOT = import.meta.dirname;
const env = (name: string): string => process.env[name] ?? '';
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const errCode = (e: unknown): unknown => (e instanceof Error && 'code' in e ? e.code : undefined);
type Json = Record<string, unknown>;
const truthy = (v: unknown): boolean => Boolean(v);
const has = (v: string | null | undefined): v is string => v !== undefined && v !== null && v !== '';
const errStack = (e: unknown): unknown => (e instanceof Error && has(e.stack) ? e.stack : e);
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const asObj = (v: unknown): Json | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;
const asText = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return '';
};
interface ActionError extends Error {
  status?: number;
  extra?: unknown;
}
const fail = (message: string, status = 400, extra?: unknown): ActionError =>
  Object.assign(new Error(message), { status, ...(extra === undefined ? {} : { extra }) });

LogTime.stampConsole();
const INST = makeInstance();
const perfLog = new Perf.PerfLog(path.join(INST.home, 'perf.log'));
const perfStats = new Perf.Stats();
const clientStats = new Perf.Stats(100);
const pushWatch = new Perf.PushWatch();
const perfSince = new Date().toISOString();
Perf.watchLoop((ms, what) => {
  perfStats.add('loop stall', ms);
  perfLog.add({ src: 'server', kind: 'stall', ms, note: (what || 'unmarked').slice(0, 100) });
});
const TEST_AGENT_FILE = Devices.testAgentFile(process.env, INST.test, INST.home);
if (TEST_AGENT_FILE !== null) process.env['CC_DEVICE_AGENT_FILE'] = TEST_AGENT_FILE;
type Agent = string;
const agentOf = Agents.agentId;
const agentLabel = (a: unknown): string => Agents.provider(a).short;
const PORT = INST.port;
const BRAIN_PORT = Number(env('CC_BRAIN_PORT') || 7879);
const HOST = '127.0.0.1';
const S = 'cc';
const HOME = os.homedir();
const NAME_MS = 2000;
let nameCache = { at: 0, name: '' };
function thisComputer(now: number = Date.now()): string {
  if (nameCache.name !== '' && now - nameCache.at < NAME_MS) return nameCache.name;
  const name = DeviceName.nameAt(INST.home, process.env, LOCAL_DEVICE);
  nameCache = { at: now, name };
  return name;
}
const CONF = path.join(INST.home, 'sessions.conf');
const PUBLIC = path.join(ROOT, 'public');
const ORIGINS = new Set([`http://${HOST}:${String(PORT)}`, `http://localhost:${String(PORT)}`]);

const BACKEND = INST.mux ? Backend.muxBackend(INST.muxSocket) : Backend.tmuxBackend(INST.tmuxArgs);
let lastKeysAt = 0;
function noteKeys(args: string[]): void {
  if (args.includes('send-keys') || args.includes('paste-buffer')) lastKeysAt = Date.now();
}
function tmux(args: string[]): Promise<string | null> {
  noteKeys(args);
  return BACKEND.run(args);
}
function tmuxIn(args: string[], input: string): Promise<string | null> {
  if (args.includes('load-buffer')) lastKeysAt = Date.now();
  return BACKEND.runIn(args, input);
}
async function typeText(id: string, text: string, agent: Agent): Promise<string | null> {
  if (Paste.inputMethod(text, Agents.provider(agent).input.pasteOver) === 'type')
    return tmux(['send-keys', '-t', id, '-l', '--', Paste.forTyping(text)]);
  const buffer = `thoth-paste-${crypto.randomBytes(6).toString('hex')}`;
  if ((await tmuxIn(['load-buffer', '-b', buffer, '-'], Paste.forPaste(text))) === null) return null;
  const out = await tmux(['paste-buffer', '-p', '-d', '-b', buffer, '-t', id]);
  if (out === null) await tmux(['delete-buffer', '-b', buffer]);
  return out;
}
function tmuxSync(args: string[]): string | null {
  noteKeys(args);
  return BACKEND.runSync(args);
}
const startGate = HookState.createStartGate();
const sleep = (ms: number): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, ms);
  });
const pollTimer = new PollGate.Soon(() => {
  void poll();
});
function pollSoon(ms: number): void {
  pollTimer.in(ms);
}
const SHELLS = new Set(['zsh', 'bash', 'sh', 'fish', '-zsh', 'login']);

async function waitForPrompt(target: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const t = await tmux(['capture-pane', '-p', '-t', target]);
    if (has(t?.trim())) return;
    await sleep(200);
  }
}

interface NewWindow {
  name: string;
  folder: string;
  sid?: string;
  run?: boolean;
  mcp?: string;
  agent?: string;
  keepBlocked?: boolean;
  forkFrom?: string;
}
async function folderCheck(folder: string, session = false): Promise<{ code: FolderAccess.FolderBlock; text: string }> {
  const code = await FolderAccess.folderBlock(folder);
  const text = code ? FolderAccess.blockedText(folder, code, { platform: process.platform, home: HOME, session }) : '';
  return { code, text };
}
const folderBlockedText = async (folder: string): Promise<string> => (await folderCheck(folder)).text;
async function windowFolder(id: string): Promise<string> {
  const out = (await tmux(['display-message', '-p', '-t', id, '#{@folder}\t#{pane_current_path}'])) ?? '';
  return (
    out
      .replace(/\n$/, '')
      .split('\t')
      .find((f) => f !== '') ?? ''
  );
}
function realFolder(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}
async function fixPaneCwd(id: string, folder: string): Promise<void> {
  if (INST.mux || folder === '') return;
  const pane = ((await tmux(['display-message', '-p', '-t', id, '#{pane_current_path}'])) ?? '').trim();
  const cd = PaneCwd.cdCommand(pane, folder, realFolder);
  if (cd === null) return;
  console.log(`window ${id}: pane folder ${pane || '?'} is not ${folder}: cd`);
  await tmux(['send-keys', '-t', id, 'C-u']);
  await tmux(['send-keys', '-t', id, '-l', '--', cd]);
  await tmux(['send-keys', '-t', id, 'Enter']);
}
async function createWindow({
  name,
  folder,
  sid = '',
  run: runIn = true,
  mcp = '',
  agent: agentIn = '',
  keepBlocked = false,
  forkFrom = '',
}: NewWindow): Promise<string> {
  const agent = agentOf(agentIn);
  const wp = FolderAccess.windowPlan({
    run: runIn,
    blocked: runIn ? (await folderCheck(folder, keepBlocked)).text : '',
    keepBlocked,
  });
  if ('error' in wp) throw new Error(wp.error);
  const { run, mark: blocked } = wp;
  const tmp = `cc-new-${String(process.pid)}-${crypto.randomBytes(4).toString('hex')}`;
  const t = `${S}:=${tmp}`;
  const opts: [string, string][] = [
    ['@folder', folder],
    ['@label', name],
    ['@created', String(Math.floor(Date.now() / 1000))],
    ...(sid ? [['@sid', sid] as [string, string]] : []),
    ...(mcp === 'brain' ? [['@mcp', 'brain'] as [string, string]] : []),
    ...(agent === Agents.defaultProvider().id ? [] : [['@agent', agent] as [string, string]]),
    ...(blocked ? [['@blocked', blocked] as [string, string]] : []),
  ];
  if (blocked) console.log(`new window: ${name}: not started: ${blocked}`);
  const winEnv = wslWindowEnv();
  const out = await tmux([
    'new-window',
    ...winEnv,
    '-d',
    '-P',
    '-F',
    '#{window_id}',
    '-t',
    `${S}:`,
    '-n',
    tmp,
    '-c',
    folder,
    ...opts.flatMap(([k, v]) => [';', 'set-option', '-w', '-t', t, k, v]),
    ';',
    'rename-window',
    '-t',
    t,
    name,
  ]);
  if (!has(out)) throw new Error('tmux new-window failed');
  const id = out.trim();
  await waitForPrompt(id);
  await fixPaneCwd(id, folder);
  await tmux(['send-keys', '-t', id, 'C-l']);
  if (run) {
    starting.add(id);
    setTimeout(() => starting.delete(id), 30000);
    await (forkFrom ? startAgent(id, forkFrom, agent, true) : startAgent(id, sid, agent));
  }
  return id;
}

const BRAIN_DIR = env('CC_BRAIN_DIR') || path.join(HOME, '.config', 'cc-brain');
const brainToken = (): string => {
  try {
    return fs.readFileSync(path.join(BRAIN_DIR, 'token'), 'utf8').trim();
  } catch {
    return '';
  }
};
let sessionFilesRun: Promise<boolean> | null = null;
async function brainSessionFiles(): Promise<{ mcp: string; settings: string } | null> {
  if (!sessionFilesRun) {
    const [file, args] = pyArgs(['-I', path.join(ROOT, 'brain', 'brain.py'), 'session-files']);
    sessionFilesRun = new Promise<boolean>((resolve) => {
      execFile(file, args, { timeout: 10000, windowsHide: true }, (err) => {
        resolve(!err);
      });
    }).finally(() => {
      sessionFilesRun = null;
    });
  }
  return (await sessionFilesRun)
    ? { mcp: path.join(BRAIN_DIR, 'session-mcp.json'), settings: path.join(BRAIN_DIR, 'session-settings.json') }
    : null;
}

const FORK_MARK = '@forkof';
ForkParents.useFile(path.join(INST.home, 'fork-parents.json'));
async function adoptFork(id: string, sid: string): Promise<void> {
  const point = ForkParents.unmark(await tmux(['show-options', '-wqv', '-t', id, FORK_MARK]));
  if (!point || point.parent === sid) return;
  if (!ForkParents.record(sid, point)) console.log(`fork ${id}: could not save that ${sid} forks ${point.parent}`);
  await tmux(['set-option', '-wu', '-t', id, FORK_MARK]);
}

const mouseStates = new Map<string, PaneModes.MouseState>();
async function turnOffLeftMouse(id: string): Promise<void> {
  const [cmd = '', mouse = '', tty = ''] = (
    (await tmux(['display-message', '-p', '-t', id, '#{pane_current_command}\t#{mouse_any_flag}\t#{pane_tty}'])) ?? ''
  )
    .trim()
    .split('\t');
  if (!PaneModes.mouseLeftOn({ running: !SHELLS.has(cmd), mouse, tty })) return;
  if (PaneModes.writeTty(tty, PaneModes.MOUSE_OFF))
    console.log(`poll: ${id}: the agent left mouse reporting on; turned it off`);
}
async function endStopped(id: string, windowSid: string): Promise<{ sid: string; pane: string; go: string }> {
  const panePid = ((await tmux(['display-message', '-p', '-t', id, '#{pane_pid}'])) ?? '').trim();
  if (!paneStopped.has(panePid)) return { sid: windowSid, pane: '', go: 'start' };
  const now = await scanPanes();
  const stopped = now.halted.get(panePid);
  const plan = StoppedAgent.restartPlan({
    windowSid,
    panePid,
    pid: stopped?.pid ?? '',
    sid: stopped?.sid ?? '',
    live: now.exact.has(panePid) && !stopped,
    rows: now.table,
  });
  if (plan.action === 'skip') {
    console.log(`start: ${id}: the agent runs again in this window; not starting a second one`);
    return { sid: '', pane: '', go: 'skip' };
  }
  if (plan.action === 'stuck' || plan.end === null) {
    if (plan.action === 'stuck')
      console.log(`start: ${id}: a stopped agent is in this window but not its own job; not starting`);
    return { sid: plan.sid, pane: '', go: plan.action === 'stuck' ? 'stuck' : 'start' };
  }
  const job = plan.end;
  restartingPanes.add(panePid);
  console.log(`start: ${id}: the agent job (pid ${String(job)}) is stopped in the shell; ending it to start it again`);
  const ended = await StoppedAgent.endProcess(job, {
    kill: (p, sig) => {
      try {
        process.kill(-p, sig);
      } catch {
        process.kill(p, sig);
      }
    },
    alive,
    sleep,
    now: Date.now,
  });
  if (!ended) console.log(`start: ${id}: the stopped agent job (pid ${String(job)}) did not end`);
  return { sid: plan.sid, pane: panePid, go: ended ? 'start' : 'stuck' };
}
const agentStarts = new Set<string>();
async function startAgent(id: string, sid: string, agent: unknown, fork = false): Promise<string> {
  if (agentStarts.has(id)) {
    console.log(`start: ${id}: a start is already running; not starting again`);
    return '';
  }
  agentStarts.add(id);
  starting.add(id);
  setTimeout(() => starting.delete(id), 30000);
  try {
    return await startAgentNow(id, sid, agent, fork);
  } finally {
    agentStarts.delete(id);
  }
}
async function startAgentNow(id: string, sid: string, agent: unknown, fork: boolean): Promise<string> {
  const { code, text: blocked } = await folderCheck(await windowFolder(id), true);
  if (blocked) {
    await tmux(['set-option', '-w', '-t', id, '@blocked', blocked]);
    if (FolderAccess.startDecision(code) === 'stop-fail-queued') failPending(id, blocked);
    console.log(`start: ${id}: not started: ${blocked}`);
    pollSoon(100);
    return blocked;
  }
  await tmux(['set-option', '-wu', '-t', id, '@blocked']);
  const restart = await endStopped(id, sid);
  try {
    if (restart.go === 'skip') return '';
    if (restart.go === 'stuck') {
      const why = 'A stopped agent is still in this window; not starting a second one. Run fg there, or close it';
      failPending(id, why);
      return why;
    }
    await typeStart(id, restart.sid, agent, fork);
  } finally {
    restartingPanes.delete(restart.pane);
  }
  return '';
}
async function typeStart(id: string, startSid: string, agent: unknown, fork: boolean): Promise<void> {
  const folder = ((await tmux(['show-options', '-wqv', '-t', id, '@folder'])) ?? '').trim();
  await fixPaneCwd(id, folder);
  const plan = Agents.provider(agent).start({
    sid: isSid(startSid) && Agents.validSid(Agents.provider(agent), startSid) ? startSid : '',
    folder,
    brain: env('CC_PANEL_NO_BRAIN') ? null : await brainSessionFiles(),
    hookPort: env('CC_PANEL_NO_HOOKS') ? null : PORT,
    hookHost: HOST,
    inst: INST,
    ...(fork ? { fork: true } : {}),
  });
  if (plan.markStarted) await tmux(['set-option', '-w', '-t', id, '@started', String(Date.now())]);
  if (plan.gate) startGate.starting(id);
  await tmux(['send-keys', '-t', id, 'C-u']);
  await tmux(['send-keys', '-t', id, '-l', '--', plan.command]);
  await tmux(['send-keys', '-t', id, 'Enter']);
}

const WINDOWS_FILE = path.join(INST.home, 'windows.json');
const launchedByThoth = ((): boolean => {
  if (process.platform !== 'darwin') return false;
  try {
    return TccMove.byLauncher(
      execFileSync('/bin/ps', ['-o', 'args=', '-p', String(process.ppid)], { encoding: 'utf8' }),
    );
  } catch {
    return false;
  }
})();
let tmuxMoving = false;
let tmuxMoveWaitLogged = '';
let tmuxMoveDone = false;
let tmuxMoveIdlePolls = 0;
const unsentBox = new Set<string>();
const lastRun = new Map<string, number>();
let restoring = false;
let restored = false;
function ensureSession(): void {
  if (restoring) return;
  let fresh = false;
  let home = '';
  if (tmuxSync(['has-session', '-t', S]) === null) {
    restored = false;
    const newServer = tmuxSync(['list-sessions', '-F', '#{session_name}']) === null;
    const made = tmuxSync([
      'new-session',
      ...wslWindowEnv(),
      '-d',
      '-P',
      '-F',
      '#{window_id}',
      '-s',
      S,
      '-n',
      'home',
      '-c',
      HOME,
    ]);
    if (made === null) return;
    home = made.trim();
    fresh = true;
    if (launchedByThoth && newServer) tmuxSync(['set-option', '-g', TccMove.OPTION, TccMove.MARK]);
  } else if ((tmuxSync(['show-options', '-qv', '-t', S, '@restored']) ?? '').trim() === '1') {
    restored = true;
    return;
  }
  const saved = Restore.load(WINDOWS_FILE);
  let conf = '';
  try {
    conf = fs.readFileSync(CONF, 'utf8');
  } catch {}
  restoring = true;
  void (async () => {
    try {
      if (home) {
        await waitForPrompt(home);
        await fixPaneCwd(home, HOME);
      }
      await scanElsewhere();
      let windows = Restore.plan(
        saved as Parameters<typeof Restore.plan>[0],
        conf,
        (sid) => elsewhere.has(sid),
        () => true,
      );
      const planned = windows;
      if (!fresh) {
        const rows = await tmux([
          'list-windows',
          '-t',
          S,
          '-F',
          '#{@sid}\t#{@label}\t#{window_name}\t#{@folder}\t#{pane_current_path}',
        ]);
        windows = Restore.missing(windows, Restore.presentWindows(rows));
        if (windows.length > 0)
          console.log(`restore: the tmux session misses ${String(windows.length)} saved window(s); building them`);
      }
      let built = 0;
      const keepIds = fresh && !INST.mux;
      let next = keepIds ? (Restore.idNumber(home) ?? -1) + 1 : null;
      const gapName = Restore.GAP_PREFIX + crypto.randomBytes(4).toString('hex');
      for (const w of Restore.buildOrder(windows)) {
        try {
          if ((await FolderAccess.folderState(w.folder)) === 'MISSING') {
            console.log(`restore: ${w.name}: its folder ${w.folder} is gone; not built`);
            continue;
          }
          if (next !== null && Restore.burnCount(next, w.id) > 0) {
            const step = Restore.idStep(next, await tmux(['list-windows', '-a', '-F', '#{window_id}']), w.id);
            for (const call of Restore.burnCommands(S, gapName, step.burn)) await tmux(call);
            next = step.next;
          }
          const id = await createWindow({
            name: w.name,
            folder: w.folder,
            sid: w.sid,
            run: w.run,
            agent: w.agent,
            keepBlocked: true,
          });
          built++;
          const n = Restore.idNumber(id);
          next = next === null || n === null ? null : n + 1;
          if (w.id && id !== w.id) console.log(`restore: ${w.name} came back as ${id} (it was ${w.id})`);
          const kept = w.run && ((await tmux(['show-options', '-wqv', '-t', id, '@blocked'])) ?? '').trim() !== '';
          if (w.run && !kept) console.log(`restore: resumed ${w.name} (${w.sid})`);
        } catch (e) {
          console.log(`restore: ${w.name}: ${errMsg(e)}`);
        }
      }
      if (home && built > 0) await tmux(['kill-window', '-t', home]);
      if (!INST.mux) {
        const present = Restore.windowsWithIds(
          await tmux([
            'list-windows',
            '-t',
            S,
            '-F',
            '#{window_id}\t#{@sid}\t#{@label}\t#{window_name}\t#{@folder}\t#{pane_current_path}',
          ]),
        );
        const m = Restore.matchSaved(present, planned, Restore.notSaved);
        for (const [wid, index] of Restore.moves(m.built, m.others))
          if ((await tmux(['move-window', '-s', wid, '-t', `${S}:${String(index)}`])) === null)
            console.log(`restore: could not move ${wid} to index ${String(index)}`);
      }
      await tmux(['set-option', '-t', S, '@restored', '1']);
      restored = true;
    } finally {
      restoring = false;
    }
  })();
}

const echoes = new Echoes.EchoStore();
const ATTACH_DIR = path.join(INST.home, 'attachments');
const { IMAGE_EXT, ATTACH_EXT, withAttachments } = Attachments;

const branchCache = new Map<string, { t: number; v: GitPlace.GitPlace }>();
function gitPlace(folder: string): GitPlace.GitPlace {
  const c = branchCache.get(folder);
  if (c && Date.now() - c.t < 30000) return c.v;
  let v: GitPlace.GitPlace;
  try {
    v = GitPlace.parse(
      execFileSync('git', GitPlace.args(folder), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }),
    );
  } catch {
    v = { branch: '', repo: '' };
  }
  branchCache.set(folder, { t: Date.now(), v });
  return v;
}

type Holders = ReturnType<typeof outsideHolders>;
type Holder = Holders extends Map<string, infer R> ? R : never;
let elsewhere: Holders = new Map<string, Holder>();
let paneSid = new Map<string, string>();
let paneStopped = new Map<string, { pid: string; sid: string }>();
const restartingPanes = new Set<string>();
async function scanPanes(o: { adopt?: boolean } = {}): Promise<{
  found: Holders;
  exact: Map<string, string>;
  halted: Map<string, { pid: string; sid: string }>;
  table: Procs.Proc[];
}> {
  const panes = new Set(
    ((await tmux(['list-panes', '-s', '-t', S, '-F', '#{pane_pid}'])) ?? '').split('\n').filter(Boolean),
  );
  const table = await Procs.procTable();
  const parent = Procs.parentMap(table);
  const ps = Procs.psText(table);
  const stoppedPids = new Set(table.filter(Procs.isStopped).map((r) => String(r.pid)));
  const inPanel = (pid: string): boolean => Procs.inPanes(pid, panes, parent);
  const found: Holders = new Map<string, Holder>();
  const exact = new Map<string, string>();
  const halted = new Map<string, { pid: string; sid: string }>();
  for (const p of Agents.providers()) {
    if (!p.outside) continue;
    try {
      const claimed = new Set(snapshot.sessions.filter((x) => x.agent === p.id && isSid(x.sid)).map((x) => x.sid));
      const out = p.outside({
        inPanel,
        parent,
        panes,
        claimed,
        takeClaimedExact: o.adopt === true,
        ps,
        stopped: (pid) => stoppedPids.has(pid),
      });
      for (const r of out.records) if (!found.has(r.sessionId)) found.set(r.sessionId, { ...r, agent: p.id });
      for (const [pane, sid] of out.paneSids ?? []) if (!exact.has(pane)) exact.set(pane, sid);
      for (const [pane, rec] of out.stoppedAgents ?? []) if (!halted.has(pane)) halted.set(pane, rec);
    } catch {}
  }
  return { found, exact, halted, table };
}
async function scanElsewhere(): Promise<void> {
  const { found, exact, halted } = await scanPanes();
  elsewhere = found;
  paneSid = exact;
  paneStopped = halted;
}

async function migrateHere(id: string, sid: string): Promise<boolean> {
  if (adoptions.has(id)) return true;
  await scanElsewhere();
  const plan = migrationPlan(elsewhere.get(sid));
  if (plan.kind === 'none') return false;
  const blocked = await folderBlockedText(await windowFolder(id));
  if (blocked) throw new Error(blocked);
  starting.add(id);
  setTimeout(() => starting.delete(id), 30000);
  if (plan.kind === 'attach') {
    await tmux(['send-keys', '-t', id, 'C-u']);
    await tmux(['send-keys', '-t', id, '-l', '--', `claude attach ${plan.jobId}`]);
    await tmux(['send-keys', '-t', id, 'Enter']);
    console.log(`migrate: ${id} attached to background job ${plan.jobId}`);
    return true;
  }
  const stopped = await Procs.stopProcess(plan.pid);
  const rec = elsewhere.get(sid);
  if (!stopped) {
    starting.delete(id);
    throw new Error(
      `The other ${agentLabel(rec?.agent)} (pid ${String(plan.pid)}) did not stop; close it there and try again`,
    );
  }
  elsewhere.delete(sid);
  await tmux(['send-keys', '-t', id, 'C-l']);
  const late = await startAgent(id, sid, rec?.agent);
  if (late) {
    starting.delete(id);
    throw new Error(late);
  }
  console.log(`migrate: ${id} stopped outside pid ${String(plan.pid)} and resumed ${sid.slice(0, 8)} here`);
  return true;
}

type ScreenOption = MenuOption;
interface ScreenParse {
  state: string;
  last: string;
  options: ScreenOption[];
  question: string;
  live?: string;
  selected?: number;
  background?: boolean;
  multi?: boolean;
  onSubmit?: boolean;
}
interface Session {
  id: string;
  index: number;
  name: string;
  folder: string;
  sid: string;
  running: boolean;
  agent: Agent;
  started: number;
  created: number;
  model?: string;
  repo?: string;
  state: string;
  last: string;
  options: ScreenOption[];
  question: string;
  live: string;
  branch: string;
  prompt: string;
  title: string;
  activity: number;
  ask?: { tool: string; detail: string; question?: true; labels?: string[] };
  background?: boolean;
  waits?: Waits;
  folderBlocked?: string;
}
type Waits = Asks.Waits;
interface Snapshot {
  sessions: Session[];
  ts: number;
  down?: boolean;
  restoring?: boolean;
  routes?: RouteRecord[];
  defaultFolder?: string;
  computer?: string;
  home?: string;
  platform?: string;
}
let snapshot: Snapshot = { sessions: [], ts: 0 };
const peerSet = Peer.createPeerSet({
  onChange: () => {
    for (const v of peerSet.views()) updateJobs.follow(v.device, v.build ?? null, v.update ?? null, v.online);
    if (peerFetch.synced) for (const w of updateJobs.waiting()) if (!peerSet.get(w.device)) updateJobs.forget(w.device);
    linkHelperSessions();
    broadcast();
  },
});
const tidyJobs = TidyJobs.createTidyJobs(
  async (signal, keep) => {
    await poll();
    const list = snapshot.sessions;
    if (!list.length) return [];
    return Tidy.normalize(await Tidy.runTidy(list, { signal }), list, keep);
  },
  () => {
    broadcast();
  },
);
const UPDATE_WAITING_FILE = path.join(INST.home, 'update-waiting.json');
const updateJobs = UpdateJobs.createJobs({
  send: (device, job) => sendUpdate(device, job.updateId),
  isOnline: (device) => peerSet.get(device)?.view().online === true,
  own: () => OWN_BUILD,
  buildOf: (device) => peerSet.get(device)?.view().build ?? null,
  onChange: () => {
    try {
      UpdateJobs.writeWaiting(UPDATE_WAITING_FILE, updateJobs.waiting());
    } catch (e) {
      console.log(`update: cannot save the waiting updates: ${errMsg(e)}`);
    }
    broadcast();
  },
});
const LEGACY_LINK_FILE = path.join(INST.home, 'peer-link-legacy');
function peerKeyTime(): number {
  try {
    return fs.statSync(path.join(INST.home, 'peer-key.json')).mtimeMs;
  } catch {
    return 0;
  }
}
if (
  DevicePush.legacyLink({
    peerToken: fs.existsSync(path.join(INST.home, 'peer-token')),
    peerKey: fs.existsSync(path.join(INST.home, 'peer-key.json')),
  })
)
  fs.writeFileSync(LEGACY_LINK_FILE, '', { mode: 0o600 });
const devicePush = DevicePush.createFollower({
  peerRound: () => {
    void syncPeers();
  },
  onGone: (names) => {
    const r = DevicePush.rotation(names, deviceIdentity()?.device ?? '', fs.existsSync(LEGACY_LINK_FILE));
    if (r.rotate) rotatePeerSecret(names, r.phone);
  },
  known: DevicePush.readApproved(path.join(INST.home, 'brain-approved.json')),
  onApproved: (ids) => {
    DevicePush.writeApproved(path.join(INST.home, 'brain-approved.json'), ids);
  },
  self: () => deviceIdentity()?.device ?? '',
  legacySince: fs.existsSync(LEGACY_LINK_FILE) ? peerKeyTime() : 0,
  listChanged: () => {
    broadcast();
  },
});
const newJobs = RemoteNew.createJobs(() => {
  savePendingNew();
  broadcast();
});
const fetchJobs = Fetch.createFetchJobs(() => {
  broadcast();
});
const makeJobs = Fetch.createMakeJobs();
const THOTH_VERSION = ((): string => {
  const v = (Devices.readJson(path.join(ROOT, 'package.json')) as { version?: unknown } | null)?.version;
  return typeof v === 'string' ? v : '';
})();
const OWN_BUILD = SelfUpdate.readBuild(ROOT, THOTH_VERSION);
console.log(`build: ${THOTH_VERSION} ${OWN_BUILD.commit.slice(0, 12) || '(commit not known)'}`);
setImmediate(() => {
  if (OWN_BUILD.commit)
    for (const device of UpdateJobs.readWaiting(UPDATE_WAITING_FILE))
      updateJobs.start(device, SelfUpdate.newUpdateId(), OWN_BUILD.commit, peerSet.get(device)?.view().online === true);
});
{
  const before = SelfUpdate.readStatus(INST.home);
  const appBuild =
    process.platform === 'darwin' && (before?.state === 'restarting' || before?.state === 'building')
      ? AppBuild.appBuildReason(
          process.platform,
          AppBuild.readApp(AppBuild.DEFAULT_APP),
          ROOT,
          AppBuild.appSource(ROOT),
        )
      : '';
  const after = SelfUpdate.settleAfterStart(before, OWN_BUILD, appBuild);
  if (after && after !== before) {
    SelfUpdate.writeStatus(INST.home, after);
    console.log(`update ${after.id}: ${after.state}${after.error ? ` (${after.error})` : ''}`);
  }
  if (after?.state === 'building') startAppBuild(after, appBuild);
}
void SelfUpdate.pruneDevLeftovers(ROOT);
const updateCache = SelfUpdate.statusReader(INST.home);
const updateStatus = (): SelfUpdate.Status | null => updateCache.get();
const SOURCES_FILE = path.join(INST.home, 'remote-sources.json');
const LINKS_FILE = path.join(INST.home, 'remote-session-sources.json');
let sessionLinks: Record<string, Fetch.Link> | null = null;
const noSource = new Set<string>();
function helperRows(): { id: string; folder?: unknown; request?: unknown }[] {
  return peerSet
    .views()
    .flatMap((v) =>
      v.sessions.map((s) => ({ id: Peer.remoteId(v.device, s.id), folder: s['folder'], request: s['request'] })),
    );
}
function linkHelperSessions(): void {
  sessionLinks ??= Fetch.loadLinks(LINKS_FILE);
  const links = sessionLinks;
  const rows = helperRows().filter(
    (r) => typeof r.request === 'string' && !noSource.has(r.request) && links[r.id]?.folder !== r.folder,
  );
  if (!rows.length) return;
  const sources = Fetch.loadSources(SOURCES_FILE);
  for (const r of rows)
    if (typeof r.request === 'string' && !Object.hasOwn(sources, r.request)) noSource.add(r.request);
  const next = Fetch.linkSessions(sessionLinks, sources, rows);
  if (!next) return;
  sessionLinks = next;
  try {
    Fetch.saveLinks(LINKS_FILE, next);
  } catch (e) {
    console.log(`fetch result: the session sources were not saved: ${errMsg(e)}`);
  }
}
Fetch.cleanBundles(path.join(INST.home, 'tmp'));
const REQUESTS_FILE = path.join(INST.home, 'remote-requests.json');
const SAVED_REQUESTS = RemoteNew.loadSaved(REQUESTS_FILE);
const newJobDevice = new Map<string, string>();
const newJobSeen = new Set<string>();
const NEW_JOBS_FILE = path.join(INST.home, 'remote-new-jobs.json');
for (const s of RemoteNew.loadPending(NEW_JOBS_FILE)) {
  newJobs.restore(s);
  newJobDevice.set(s.requestId, s.device);
  if (s.seen) newJobSeen.add(s.requestId);
}
let newJobsSaved = '';
function savePendingNew(): void {
  const list = RemoteNew.pendingList(newJobs, newJobDevice, newJobSeen);
  const text = JSON.stringify(list);
  if (text === newJobsSaved || (!list.length && newJobsSaved === '')) return;
  try {
    RemoteNew.savePending(NEW_JOBS_FILE, list);
    newJobsSaved = text;
  } catch (e) {
    console.log(`remote new: the jobs were not saved: ${errMsg(e)}`);
  }
}
function stateOut(): ReturnType<typeof sessionsOut> & {
  joins: Joins.JoinRequest[];
  confirms: LocalAuth.PendingView[];
  confirmBlock: string;
  confirmPrompt: string;
  confirmPrompting: string;
  authKeyId: string;
  termScrollback: number;
  devicesRev: number;
} {
  return {
    ...sessionsOut(),
    joins,
    confirms: confirms.waiting(Date.now()),
    confirmBlock: confirmBlock(),
    confirmPrompt: confirmPrompt(),
    confirmPrompting: helloBusy,
    authKeyId: LocalAuth.keyId(heldKey()),
    termScrollback: Backend.termScrollback(INST.mux),
    devicesRev: devicePush.rev(),
  };
}
function localSessions(): object[] {
  const own = newJobs
    .rows()
    .filter((j) => !newJobDevice.has(j.requestId))
    .map((j) => RemoteNew.jobRow(j));
  return [
    ...snapshot.sessions.map((x) => {
      const request = newJobs.requestOf(x.id) || RemoteNew.savedRequest(SAVED_REQUESTS, x.id, x.folder);
      return request ? { ...x, request } : x;
    }),
    ...own,
  ];
}
function peerStateOut(): { sessions: unknown[]; build: unknown; update: unknown; tidy: unknown } {
  return {
    sessions: localSessions(),
    build: OWN_BUILD,
    update: SelfUpdate.statusView(updateStatus()),
    tidy: tidyJobs.list(),
  };
}
function sessionsOut(): Omit<Snapshot, 'sessions'> & { sessions: object[] } & Record<string, unknown> {
  const views = peerSet.views();
  const local = localSessions();
  const tidy = PeerTidy.mergeJobs(tidyJobs.list(), views);
  const extra = {
    build: OWN_BUILD,
    update: SelfUpdate.statusView(updateStatus()),
    peers: peersView(),
    ...(tidy.length ? { tidy } : {}),
  };
  if (!views.length) return { ...snapshot, ...extra, sessions: local };
  sessionLinks ??= Fetch.loadLinks(LINKS_FILE);
  const links = sessionLinks;
  const merged: object[] = Peer.mergeSessions(local, views).map((x) => {
    if (x.device === undefined) return x;
    const f = fetchJobs.latest(x.id);
    const fetchable = Fetch.startedHere(links, x);
    return { ...x, ...(f ? { fetch: Fetch.fetchView(f) } : {}), ...(fetchable ? { fetchable } : {}) };
  });
  for (const [rid, device] of newJobDevice) {
    const job = newJobs.get(rid);
    if (!job || job.state === 'cancelled') continue;
    const view = views.find((v) => v.device === device);
    if (
      !newJobSeen.has(rid) &&
      view?.sessions.some((x) => x.id === RemoteNew.rowId(rid) || x['request'] === rid) === true
    ) {
      newJobSeen.add(rid);
      savePendingNew();
    }
    if (newJobSeen.has(rid)) continue;
    merged.push({
      ...RemoteNew.jobRow({ ...job, state: job.state === 'done' ? 'preparing' : job.state }),
      id: Peer.remoteId(device, RemoteNew.rowId(rid)),
      device,
      offline: !(view?.online ?? false),
    });
  }
  return { ...snapshot, ...extra, sessions: merged };
}
const prevState = new Map<string, string>();
const menuSince = new Map<string, { key: string; at: number }>();
const choosing = new Map<string, ReturnType<typeof Choose.start>>();
const lastArrowAt = new Map<string, number>();
const lastEnterAt = new Map<string, number>();
const menuKey = (p: { question: string; options: { label: string }[] }): string =>
  `${p.question}|${p.options.map((o) => o.label).join('|')}`;

type HookRec = NonNullable<ReturnType<typeof HookState.applyHook>>;
const HOOK_FILE = path.join(INST.home, 'hook-state.json');
const hookRecs = new Map<string, HookRec>(
  Object.entries(
    ((): Record<string, HookRec> => {
      try {
        return JSON.parse(fs.readFileSync(HOOK_FILE, 'utf8')) as Record<string, HookRec>;
      } catch {
        return {};
      }
    })(),
  ),
);
const idleSince = new Map<string, number>();
const bgGoneSince = new Map<string, number>();
const boxSeen = new Map<string, Asks.BoxSeen>();
const typingInto = new Set<string>();
const paneWindow = new Map<string, string>();
let hookSave: NodeJS.Timeout | undefined;
function saveHookRecs(): void {
  clearTimeout(hookSave);
  hookSave = setTimeout(() => {
    try {
      fs.mkdirSync(INST.home, { recursive: true });
      fs.writeFileSync(HOOK_FILE, JSON.stringify(Object.fromEntries(hookRecs)));
    } catch {}
  }, 500);
}
type HookPayload = HookState.HookEventPayload;
const permAsked = new Map<string, number>();
async function onPermNeed(event: string, pane: string, payload: HookPayload): Promise<void> {
  const ids = PermNeed.wanted(event, payload as Parameters<typeof PermNeed.wanted>[1]);
  if (!ids.length) return;
  const st = await Permissions.state({ tmuxArgs: INST.tmuxArgs });
  const missing = Permissions.checks(st).filter((c) => !c.ok && ids.includes(c.id));
  const id = paneWindow.get(pane);
  const session = snapshot.sessions.find((x) => x.id === id)?.name ?? '';
  for (const c of missing) {
    if (!PermNeed.shouldAsk(permAsked, c.id)) continue;
    const msg = JSON.stringify({
      type: 'permAsk',
      perm: { id: c.id, name: c.name, pane: c.pane },
      app: c.app,
      session,
    });
    for (const ws of stateClients) if (ws.readyState === 1) ws.send(msg);
  }
}

let hookPoll: NodeJS.Timeout | null = null;
async function onHook(event: string, pane: string, payload: HookPayload): Promise<void> {
  if (!/^%\d+$/.test(pane)) return;
  let id = paneWindow.get(pane) ?? '';
  if (!id) id = ((await tmux(['display-message', '-p', '-t', pane, '#{window_id}'])) ?? '').trim();
  if (!/^@\d+$/.test(id)) return;
  const agent =
    snapshot.sessions.find((x) => x.id === id)?.agent ??
    ((await tmux(['show-options', '-wqv', '-t', id, '@agent'])) ?? '').trim();
  if (agentQuotas.event(Agents.provider(agent), event, payload)) return;
  startGate.hook(id, event);
  if (event === 'SessionStart')
    for (const p of Agents.providers())
      p.noteSessionFile?.(asText(payload['session_id']), asText(payload['transcript_path']));
  if (event === 'UserPromptSubmit') {
    echoes.received(id, asText(payload['prompt']), env('CC_PANEL_NO_BRAIN') ? 'working' : 'brain');
  }
  const rec = HookState.applyHook(hookRecs.get(id) ?? null, event, payload);
  if (!rec || rec === hookRecs.get(id)) return;
  hookRecs.set(id, rec);
  saveHookRecs();
  hookPoll ??= setTimeout(() => {
    hookPoll = null;
    void poll();
  }, 50);
}

interface TInfo {
  reply: string;
  prompt: string;
  title: string;
  mtime: number;
  lastMsg: number;
  busy?: boolean;
  final?: string;
  model?: string;
}

const poll = PollGate.serial(pollOnce, {
  onStuck: () => {
    console.log(`poll: a poll has not ended after ${String(PollGate.STUCK_MS / 1000)} s (tmux?): the next one starts`);
  },
});
async function pollOnce(run: PollGate.Run = { current: () => true }): Promise<void> {
  const fmt =
    '#{window_id}\t#{window_index}\t#{window_name}\t#{pane_current_command}\t#{pane_current_path}\t#{@folder}\t#{@sid}\t#{window_activity}\t#{@label}\t#{pane_pid}\t#{@created}\t#{@agent}\t#{@started}\t#{pane_id}\t#{@blocked}\t#{mouse_any_flag}';
  const listedAt = Date.now();
  const pollStart = performance.now();
  const took = { list: 0, capture: 0, info: 0, waits: 0, branch: 0 };
  const timed = <T>(k: keyof typeof took, t: number, v: T): T => {
    took[k] += performance.now() - t;
    return v;
  };
  const out = timed('list', performance.now(), await tmux(['list-windows', '-t', S, '-F', fmt]));
  if (!run.current()) return;
  if (out === null) {
    ensureSession();
    snapshot = { sessions: [], ts: Date.now(), down: true, restoring, computer: thisComputer(), home: HOME };
    broadcast();
    return;
  }
  const sessions: Session[] = [];
  const rows = out.split('\n').filter(Boolean);
  const unsure = rows.some((r) => {
    const c = r.split('\t');
    const pane = c[9] ?? '';
    return SHELLS.has(c[3] ?? '') && paneSid.has(pane) && !paneStopped.has(pane);
  });
  if (unsure) {
    await scanElsewhere();
    if (!run.current()) return;
  }
  const claimedBy = new Map<string, Set<string>>();
  for (const c of rows.map((r) => r.split('\t'))) {
    const known = c[6] ?? '';
    if (!isSid(known)) continue;
    const a = agentOf(c[11]);
    claimedBy.set(a, (claimedBy.get(a) ?? new Set<string>()).add(known));
  }
  for (const row of rows) {
    const [
      id = '',
      index = '',
      winName = '',
      cmd = '',
      cwd = '',
      folderOpt = '',
      sidOpt = '',
      ,
      label = '',
      panePid = '',
      createdOpt = '',
      agentOpt = '',
      started = '',
      paneId = '',
      folderBlockedOpt = '',
      mouseFlag = '',
    ] = row.split('\t');
    let sid = sidOpt;
    let created = createdOpt;
    if (paneId) paneWindow.set(paneId, id);
    const agent = agentOf(agentOpt);
    const prov = Agents.provider(agent);
    if (!created) {
      created = String(Math.floor(Date.now() / 1000));
      void tmux(['set-option', '-w', '-t', id, '@created', created]);
    }
    if (winName === 'home' || winName.startsWith(Restore.GAP_PREFIX)) continue;
    const name = label || winName;
    const folder = folderOpt || cwd;
    const running = paneRunning(cmd, panePid, paneSid, SHELLS, new Set([...paneStopped.keys(), ...restartingPanes]));
    if (
      !startGate.waiting(id) &&
      PaneModes.mouseStep(mouseStates, id, {
        running,
        stoppedPid: running ? '' : (paneStopped.get(panePid)?.pid ?? ''),
        mouseOn: mouseFlag === '1',
      })
    )
      await turnOffLeftMouse(id);
    const tCap = performance.now();
    const screen = timed('capture', tCap, (await tmux(['capture-pane', '-p', '-J', '-t', id, '-S', '-200'])) ?? '');
    if (!run.current()) return;
    const parsed: ScreenParse = running
      ? screenOf(agent).parse(screen)
      : { state: 'stopped', last: '', options: [], question: '' };
    let state = parsed.state;
    let last = parsed.last;
    let live = parsed.live ?? '';
    if (!running) {
      const m = screen.replace(ANSI, '').match(/⏺\s*(.+)/g);
      if (m) last = (m.at(-1) ?? '').replace(/^⏺\s*/, '');
    }
    {
      const claimed = claimedBy.get(agent) ?? new Set<string>();
      const hr = hookRecs.get(id);
      const found = prov.resolveSid({
        running,
        sid,
        folder,
        started: Number(started) || 0,
        hookSid: hr && isSid(hr.sid) ? hr.sid : '',
        paneSid: paneSid.get(panePid) ?? '',
        claimed,
      });
      if (found && found !== sid) {
        await tmux(['set-option', '-w', '-t', id, '@sid', found]);
        await adoptFork(id, found);
        if (!run.current()) return;
        claimed.delete(sid);
        sid = found;
        claimed.add(found);
        claimedBy.set(agent, claimed);
      }
    }
    {
      const since = HookState.screenSince(
        { idleSince: idleSince.get(id) ?? 0, bgGoneSince: bgGoneSince.get(id) ?? 0 },
        { state, background: parsed.background },
        Date.now(),
      );
      idleSince.set(id, since.idleSince);
      bgGoneSince.set(id, since.bgGoneSince);
    }
    const released = startGate.poll(id, { running, idleSince: idleSince.get(id) ?? 0 });
    if (released) console.log(`delivery: ${id}: typing allowed (${released})`);
    if (released === 'the agent process ended') failPending(id, 'Claude exited before it was ready; not sent');
    let hooked: boolean;
    let ask: { tool: string; detail: string; question?: true; labels?: string[] } | null = null;
    let background: boolean;
    {
      let rec = hookRecs.get(id) ?? null;
      if (rec && !running) {
        hookRecs.delete(id);
        saveHookRecs();
        rec = null;
      }
      if (rec && has(rec.sid) && isSid(sid) && !prov.sameConversation(folder, rec.sid, sid)) rec = null;
      hooked = !!rec && rec.state !== 'stopped';
      ({ state, background } = HookState.sessionState({
        running,
        screen: { state, options: parsed.options },
        rec,
        idleSince: idleSince.get(id) ?? 0,
        bgGoneSince: bgGoneSince.get(id) ?? 0,
      }));
      if (state !== 'working') live = '';
      else if (!live) live = 'Working';
      if (state === 'needs' && rec?.ask)
        ask = {
          tool: asText(rec.ask.tool),
          detail: asText(rec.ask.detail),
          ...(rec.ask.question === true ? { question: true as const } : {}),
          ...(Array.isArray(rec.ask.labels) ? { labels: rec.ask.labels.map((l) => asText(l)) } : {}),
        };
    }
    const blocked = isBlocked({ running, sid }, elsewhere);
    const tinfo: TInfo | null = timed(
      'info',
      performance.now(),
      Perf.during(`poll info ${agent}`, () => prov.info(sid, folder)),
    );
    if (!hooked && running && state === 'idle' && tinfo?.busy === true && Date.now() - tinfo.mtime < 30 * 60000) {
      state = 'working';
      live = live || 'Working';
    }
    if (tinfo && (!last || !running)) last = tinfo.reply || last;
    let waits: Waits | null = null;
    if (HookState.takesInput({ state, background }) && !blocked && prov.can.asks)
      waits = timed('waits', performance.now(), await waitsOf(id, prov, screen, tinfo, run.current));
    else boxSeen.delete(id);
    if (running && !prov.can.asks && prov.inputBoxText(screen) !== '') unsentBox.add(id);
    else unsentBox.delete(id);
    if (!run.current()) return;
    const place = timed(
      'branch',
      performance.now(),
      Perf.during('poll branch', () => gitPlace(folder)),
    );
    const branch = place.branch;
    const folderBlocked = FolderAccess.shownBlock(running, folderBlockedOpt);
    sessions.push({
      id,
      index: Number(index),
      name,
      folder,
      sid,
      running,
      agent,
      started: Number(started) || 0,
      created: Number(created) * 1000 || 0,
      ...(place.repo === '' ? {} : { repo: place.repo }),
      ...(tinfo?.model !== undefined && tinfo.model !== '' ? { model: tinfo.model } : {}),
      state: blocked ? 'elsewhere' : state,
      ...(background && !blocked ? { background: true } : {}),
      last,
      options: parsed.options,
      question: parsed.question,
      live,
      branch,
      prompt: tinfo ? tinfo.prompt : '',
      title: tinfo ? tinfo.title : '',
      activity: lastMessageTime(tinfo, created),
      ...(ask && !blocked ? { ask } : {}),
      ...(waits ? { waits } : {}),
      ...(folderBlocked === undefined ? {} : { folderBlocked }),
    });
    prevState.set(id, state);
    if (parsed.options.length) {
      const key = menuKey(parsed);
      if (menuSince.get(id)?.key !== key) menuSince.set(id, { key, at: Date.now() });
    } else menuSince.delete(id);
  }
  startGate.keep(new Set(sessions.map((x) => x.id)), listedAt);
  for (const k of boxSeen.keys()) if (!sessions.some((x) => x.id === k)) boxSeen.delete(k);
  for (const k of mouseStates.keys()) if (!sessions.some((x) => x.id === k)) mouseStates.delete(k);
  for (const k of menuSince.keys()) if (!sessions.some((x) => x.id === k)) menuSince.delete(k);
  for (const k of lastArrowAt.keys()) if (!sessions.some((x) => x.id === k)) lastArrowAt.delete(k);
  for (const k of lastEnterAt.keys()) if (!sessions.some((x) => x.id === k)) lastEnterAt.delete(k);
  snapshot = {
    sessions,
    ts: Date.now(),
    restoring,
    routes: routes.slice(0, 30),
    defaultFolder: defaultFolder(),
    computer: thisComputer(),
    home: HOME,
    platform: process.platform,
  };
  if (restored && !restoring) {
    Restore.save(WINDOWS_FILE, Restore.record(sessions, lastRun));
    void tccTmuxMove(sessions);
  }
  pushToPhones(sessions);
  const pollMs = performance.now() - pollStart;
  perfStats.add('poll', pollMs);
  for (const [k, v] of Object.entries(took)) perfStats.add(`poll ${k}`, v);
  if (pollMs > Perf.SLOW.poll)
    perfLog.add({
      src: 'server',
      kind: 'poll',
      ms: pollMs,
      n: sessions.length,
      note: Object.entries(took)
        .map(([k, v]) => `${k} ${String(Math.round(v))}`)
        .join(' '),
    });
  broadcast();
  void flushPending();
}

const asksJudge = new Asks.AsksJudge(Asks.claudeAsks(path.join(INST.home, 'router')), {
  file: path.join(INST.home, 'asks.json'),
  onAnswer: () => {
    pollSoon(0);
  },
});

async function waitsOf(
  id: string,
  prov: Pick<AgentProvider, 'inputBoxText' | 'draftText'>,
  screen: string,
  tinfo: TInfo | null,
  current: () => boolean = () => true,
): Promise<Waits | null> {
  const now = Date.now();
  if (typingInto.has(id)) {
    boxSeen.delete(id);
    return Asks.waitsFrom(undefined, asksJudge.of(tinfo?.final ?? ''), now);
  }
  const box = prov.inputBoxText(screen);
  const old = boxSeen.get(id);
  const draft = Asks.needsCapture(old, box, now)
    ? (prov.draftText ?? draftText)((await tmux(['capture-pane', '-p', '-e', '-t', id])) ?? '')
    : null;
  if (!current()) return null;
  const seen = Asks.seeBox(old, box, draft, now);
  boxSeen.set(id, seen);
  return Asks.waitsFrom(seen, asksJudge.of(tinfo?.final ?? ''), now);
}

type Pending = Queue.Queued;
const pending = new Map<string, Pending[]>();
function failPending(id: string, error: string): void {
  const queue = pending.get(id);
  if (!queue) return;
  pending.delete(id);
  for (const q of queue) setRoute(q.routeId, { status: 'error', error });
  console.log(`delivery: ${id}: ${String(queue.length)} queued message(s) dropped: ${error}`);
}
const starting = new Set<string>();
let flushing = false;
async function flushPending(): Promise<void> {
  if (flushing || !pending.size) return;
  flushing = true;
  try {
    for (const [id, queue] of pending) {
      const s = snapshot.sessions.find((x) => x.id === id);
      if (!s) {
        for (const q of queue) setRoute(q.routeId, { status: 'error', error: 'Session closed' });
        pending.delete(id);
        continue;
      }
      if (s.state === 'stopped') {
        if (!starting.has(id)) {
          starting.add(id);
          setTimeout(() => starting.delete(id), 30000);
          void startAgent(id, isSid(s.sid) ? s.sid : '', s.agent).catch((e: unknown) => {
            console.log(`delivery: ${id}: start failed: ${errMsg(e)}`);
          });
        }
        continue;
      }
      const q = queue[0];
      if (!q || !Queue.mayFlush(HookState.takesInput(s), s.state, q)) continue;
      if (Asks.holdsDraft(s) && !Paste.stillInBox(s.waits?.text ?? '', q.text)) continue;
      if (startGate.waiting(id)) continue;
      const prov = Agents.provider(s.agent);
      if (s.started && Date.now() - s.started < prov.input.settleMs) continue;
      if (prov.received) {
        if (q.typedAt !== undefined && prov.received(s, q.text, q.typedAt)) {
          Queue.drop(queue, q);
          if (!queue.length) pending.delete(id);
          setRoute(q.routeId, { status: 'sent' });
          continue;
        }
        q.typedAt = q.typedAt ?? Date.now();
      }
      typingInto.add(id);
      q.typing = true;
      const result = await typeMessage(id, q, s.agent, () => {
        q.typed = true;
      }).finally(() => {
        typingInto.delete(id);
        q.typing = false;
      });
      if (result === 'menu') {
        continue;
      }
      const sent =
        result === 'sent' ||
        (prov.received !== undefined &&
          q.typedAt !== undefined &&
          prov.received(snapshot.sessions.find((x) => x.id === id) ?? s, q.text, q.typedAt));
      Queue.drop(queue, q);
      if (!queue.length) pending.delete(id);
      if (!sent && q.routeId === null) console.log(`delivery: ${id}: a queued message was typed but not taken`);
      setRoute(
        q.routeId,
        sent
          ? { status: 'sent' }
          : {
              status: 'error',
              error: `The message was typed but ${agentLabel(s.agent)} did not take it; press Enter in the session`,
            },
      );
    }
  } finally {
    flushing = false;
  }
}
interface ScreenReader {
  parse: (screen: string) => ScreenParse;
  box: (screen: string) => string;
}
const screenOf = (agent: unknown): ScreenReader => {
  const p = Agents.provider(agent);
  return { parse: p.parseScreen, box: p.inputBoxText };
};
async function afterPaste(id: string, text: string, agent: unknown): Promise<void> {
  const p = Agents.provider(agent);
  const dialog = p.pasteDialog;
  if (!dialog || Paste.inputMethod(text, p.input.pasteOver) !== 'paste') return;
  let seen = 0;
  for (const end = Date.now() + 2000; Date.now() < end;) {
    const screen = (await tmux(['capture-pane', '-p', '-J', '-t', id])) ?? '';
    if (dialog(screen)) {
      await tmux(['send-keys', '-t', id, 'Escape']);
      await sleep(250);
      return;
    }
    seen = p.inputBoxText(screen) ? seen + 1 : 0;
    if (seen >= 2) return;
    await sleep(150);
  }
}
async function screenState(id: string, agent: unknown): Promise<string> {
  return screenOf(agent).parse((await tmux(['capture-pane', '-p', '-J', '-t', id])) ?? '').state;
}
async function typeMessage(
  id: string,
  q: Queue.Queued,
  agent: Agent = '',
  onTyped?: () => void,
): Promise<'sent' | 'menu' | 'stuck'> {
  const { text } = q;
  const { parse, box: boxText } = screenOf(agent);
  if (!Queue.typable(await screenState(id, agent), q)) return 'menu';
  const prov = Agents.provider(agent);
  if (prov.input.clearAlways || boxText((await tmux(['capture-pane', '-p', '-J', '-t', id])) ?? '')) {
    await Paste.clearBox(
      {
        box: async () => boxText((await tmux(['capture-pane', '-p', '-J', '-t', id])) ?? ''),
        press: async () => {
          await tmux(['send-keys', '-t', id, prov.input.clearKey]);
        },
        wait: sleep,
      },
      prov.input.clearUntilEmpty,
    );
  }
  await typeText(id, text, agentOf(agent));
  onTyped?.();
  const typedAt = Date.now();
  let echoed = false;
  while (Date.now() - typedAt < 10000) {
    const screen = (await tmux(['capture-pane', '-p', '-J', '-t', id])) ?? '';
    if (prov.pasteDialog?.(screen) === true) {
      await tmux(['send-keys', '-t', id, 'Escape']);
      await sleep(200);
      continue;
    }
    if (parse(screen).state === 'needs') return 'menu';
    if (boxText(screen)) {
      echoed = true;
      break;
    }
    await sleep(100);
  }
  await sleep(Math.max(0, Math.min(3000, 150 + text.length / 2) - (Date.now() - typedAt)));
  const command = prov.can.commands && Commands.parse(text) !== null;
  let pressed = false;
  for (const wait of [700, 1000, 1500, 2000, 2500, 3000, 3000]) {
    if ((await screenState(id, agent)) === 'needs') return Commands.menuAfterEnter({ command, pressed, echoed });
    await tmux(['send-keys', '-t', id, 'Enter']);
    pressed = true;
    await sleep(wait);
    const screen = (await tmux(['capture-pane', '-p', '-J', '-t', id])) ?? '';
    if (parse(screen).state === 'needs') return Commands.menuAfterEnter({ command, pressed, echoed });
    const box = boxText(screen);
    if (!box) {
      if (echoed) return 'sent';
      continue;
    }
    echoed = true;
    if (!Paste.stillInBox(box, text, prov.input.pastedCount)) return 'sent';
  }
  return 'stuck';
}
async function deliver(
  id: string,
  text: string,
  routeId: string | null,
  orig?: { sent: string; files: string[] },
): Promise<string> {
  const s = snapshot.sessions.find((x) => x.id === id);
  if (!s) throw new Error('No such session');
  if (s.state === 'elsewhere') await migrateHere(id, s.sid);
  let queue = pending.get(id);
  if (!queue) {
    queue = [];
    pending.set(id, queue);
  }
  const route = routeId === null ? undefined : routes.find((r) => r.id === routeId);
  const q = Queue.newQueued(text, routeId, Queue.ownerWords(orig, route?.text));
  queue.push(q);
  setRoute(routeId, {
    status: HookState.takesInput(s) && !Asks.holdsDraft(s) ? 'sending' : 'queued',
    target: id,
    targetName: s.name,
  });
  void flushPending();
  return q.qid;
}

const adoptions = new Map<string, { sid: string; pid: number; until: number; agent: Agent }>();
let adoptTimer: NodeJS.Timeout | null = null;
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errCode(e) === 'EPERM';
  }
}
async function checkAdoptions(): Promise<void> {
  for (const [id, a] of adoptions) {
    if (alive(a.pid)) {
      if (Date.now() > a.until) adoptions.delete(id);
      continue;
    }
    adoptions.delete(id);
    if (starting.has(id)) continue;
    await tmux(['send-keys', '-t', id, 'C-l']);
    await startAgent(id, a.sid, a.agent);
    pollSoon(300);
  }
  if (!adoptions.size && adoptTimer) {
    clearInterval(adoptTimer);
    adoptTimer = null;
  }
}
function watchAdoptions(): void {
  if (adoptTimer) return;
  adoptTimer = setInterval(() => {
    void checkAdoptions();
  }, 300);
}

type RouterDecision = ReturnType<typeof router.splitTasks>[number];
interface RouteRecord {
  id: string;
  ts: number;
  text: string;
  status?: string | undefined;
  error?: string | undefined;
  target?: string | undefined;
  targetName?: string | undefined;
  decided?: string | undefined;
  reason?: string | undefined;
  confidence?: number | undefined;
  choices?: { id: string; name: string }[] | undefined;
  folder?: string | undefined;
  newName?: string | undefined;
  defaultFolder?: string | undefined;
  agent?: string | undefined;
  action?: string | undefined;
  device?: string | undefined;
  sid?: string | undefined;
  busy?: string | undefined;
  briefFrom?: string[] | undefined;
  deviceChoice?: string | undefined;
  deviceRule?: string | undefined;
  handoffId?: string | undefined;
  tasks?: string[] | undefined;
  plan?: unknown[] | undefined;
  task?: string | undefined;
  parent?: string | undefined;
  part?: string | undefined;
  command?: boolean | undefined;
}
type RoutePatch = Partial<Omit<RouteRecord, 'id' | 'ts'>>;
const ROUTES_FILE = path.join(
  INST.home,
  env('CC_PANEL_HOME') || PORT === 7878 ? 'routes.json' : `routes-${String(PORT)}.json`,
);
let routes: RouteRecord[] = [];
try {
  routes = JSON.parse(fs.readFileSync(ROUTES_FILE, 'utf8')) as RouteRecord[];
} catch {
  routes = [];
}
const commandLists = new Map(
  Agents.providers().flatMap((p) => {
    const ask = p.listCommands;
    return p.can.commands && ask ? [[p.id, Commands.cache({ askFn: (folder) => ask(folder) })] as const] : [];
  }),
);
const folderLists = FileSearch.sharedLister();
let routeSeq = Date.now();
const nextRouteId = (): string => `r${String(++routeSeq)}`;
function saveRoutes(): void {
  try {
    fs.writeFileSync(ROUTES_FILE, JSON.stringify(routes.slice(0, 50), null, 1));
  } catch {}
}
function setRoute(rid: string | null, patch: RoutePatch): void {
  const r = routes.find((x) => x.id === rid);
  if (!r) return;
  Object.assign(r, patch);
  saveRoutes();
  snapshot.routes = routes.slice(0, 30);
  broadcast();
}

let testScope: { ids: Set<string>; until: number } | null = null;
function routable(): Session[] {
  const scope = testScope;
  if (scope && Date.now() < scope.until) return snapshot.sessions.filter((s) => scope.ids.has(s.id));
  testScope = null;
  return snapshot.sessions;
}

function defaultFolder(): string {
  let f = env('CC_PANEL_DEFAULT_FOLDER');
  if (!f) {
    try {
      f = asText(asObj(JSON.parse(fs.readFileSync(path.join(INST.home, 'settings.json'), 'utf8')))?.['defaultFolder']);
    } catch {}
  }
  f = (f || path.join(HOME, 'code')).replace(/^~(?=\/|$)/, HOME);
  if (!fs.existsSync(f)) fs.mkdirSync(f, { recursive: true });
  return f;
}

function taskName(name: string | undefined, text: string): string {
  const n = (name ?? '').trim();
  if (n) return n.slice(0, 30);
  const words = text.replace(/\s+/g, ' ').trim().slice(0, 24);
  return words || 'task';
}

function lastMessageTime(tinfo: TInfo | null, created: string): number {
  if (tinfo && tinfo.lastMsg) return tinfo.lastMsg;
  return Number(created) * 1000 || 0;
}

function routerSessions(): (Session & { queued: number; topics: string[] })[] {
  return routable().map((s) => ({
    ...s,
    queued: queuedCount(s.id),
    topics: history(s.folder)
      .slice(0, 5)
      .map((h) => h.title || h.first.slice(0, 60)),
  }));
}

const BRAIN_MCP = path.join(ROOT, 'brain', 'mcp_server.py');
let LOCAL_DEVICE = '';
interface BrainTarget {
  cloud: boolean;
  url: URL;
  token: string;
}
function brainTarget(): BrainTarget {
  return (
    deviceTarget() ?? { cloud: false, url: new URL(`http://127.0.0.1:${String(BRAIN_PORT)}`), token: brainToken() }
  );
}
type Requester = (opts: http.RequestOptions, cb: (res: http.IncomingMessage) => void) => http.ClientRequest;
function brainOptions(
  t: BrainTarget,
  method: string,
  apiPath: string,
  timeout: number,
): { request: Requester; opts: http.RequestOptions } {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if ((t.cloud || method === 'POST') && t.token) headers['Authorization'] = 'Bearer ' + t.token;
  const secure = t.url.protocol === 'https:';
  return {
    request: secure ? https.request : http.request,
    opts: { host: t.url.hostname, port: t.url.port || (secure ? 443 : 80), path: apiPath, method, headers, timeout },
  };
}
interface BrainReply {
  status: number;
  json: unknown;
}
function brainRequest(
  method: string,
  apiPath: string,
  body: object | null | undefined,
  { target = brainTarget(), timeout = 30000 }: { target?: BrainTarget; timeout?: number } = {},
): Promise<BrainReply> {
  return new Promise((resolve, reject) => {
    const { request, opts } = brainOptions(target, method, apiPath, timeout);
    const req = request(opts, (res) => {
      let data = '';
      res.on('data', (c: Buffer) => {
        data += c.toString();
      });
      res.on('end', () => {
        let json: unknown;
        try {
          json = JSON.parse(data || 'null');
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(Object.assign(new Error('brain timeout'), { code: 'ETIMEDOUT' })));
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
async function brainCall(method: string, apiPath: string, body?: object): Promise<unknown> {
  const r = await brainRequest(method, apiPath, body);
  if (r.json === undefined) throw new Error('bad brain reply');
  return r.json;
}
interface BrainDevice {
  id?: string;
  name: string;
  transport?: string;
  status?: string;
  last_sync?: unknown;
  last_seen?: unknown;
  sessions?: unknown;
}
const deviceArray = (v: unknown): BrainDevice[] | null => (Array.isArray(v) ? (v as BrainDevice[]) : null);
let brainDevices: DevicePick.Device[] = [];
const pickDevices = (): DevicePick.Device[] => DevicePick.withPeers(brainDevices, (n) => peerSet.get(n) !== undefined);
async function brainUp(): Promise<boolean> {
  try {
    const devs = deviceArray(await brainCall('GET', '/api/devices'));
    brainDevices = DevicePick.readDevices(devs);
    if (!devs) return false;
    const cd = cloudDevice();
    if (cd) LOCAL_DEVICE = confDevice(cd);
    else {
      const local = devs.find((d) => d.transport === 'local');
      if (local) takeBrainName(local.name, false);
    }
    return true;
  } catch {
    brainDevices = [];
    return false;
  }
}

const AGENT_DEVICE_FILE = Devices.agentFile();
const readJson = Devices.readJson;
function cloudIdentity(): ReturnType<typeof Devices.identityAt> {
  return Devices.identityAt(INST.home, AGENT_DEVICE_FILE);
}
const confDevice = (c: Devices.DeviceConf | null): string => asText(c?.['device']);
function cloudDevice(): Devices.DeviceConf | null {
  const id = cloudIdentity();
  return id ? id.conf : null;
}
interface SelfPushResult {
  at: number;
  ok: boolean;
  message: string;
  sessions: number | undefined;
}
const selfPush: { running: boolean; last: SelfPushResult | null } = { running: false, last: null };
function pushSelf(): Promise<SelfPushResult | null> {
  const id = cloudIdentity();
  if (selfPush.running || !id || !id.push || env('CC_PANEL_NO_CLOUD_PUSH')) return Promise.resolve(selfPush.last);
  selfPush.running = true;
  return new Promise((resolve) => {
    const hub = id.conf.hub ?? '';
    execFile(
      ...pyArgs(['-I', path.join(ROOT, 'device', 'device_agent.py'), 'push']),
      {
        env: { ...process.env, CC_DEVICE_CONF: id.file, CC_DEVICE_NO_REJOIN: '1' },
        timeout: 600000,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, out, errOut) => {
        let text = (out || errOut || (err ? err.message : '')).trim().split('\n').pop() ?? '';
        const m = /the brain has (\d+)/.exec(text);
        if (err?.code === 7) {
          text = `This computer's device file came from another computer and was set aside. Join this computer again: thoth setup --hub ${hub} --name ${Devices.hostName()}, then Approve it on one of your other computers.`;
          console.log('cloud push: ' + text);
        }
        selfPush.last = {
          at: Date.now(),
          ok: !err,
          message: text.slice(0, 300),
          sessions: m ? Number(m[1]) : undefined,
        };
        selfPush.running = false;
        resolve(selfPush.last);
      },
    );
  });
}
setInterval(() => {
  void pushSelf();
}, 5 * 60_000).unref();
setTimeout(() => {
  void pushSelf();
}, 5000).unref();

const IS_WSL = isWsl();
const beat = {
  projects: { at: 0, key: '\u0000', list: [] as Heartbeat.Project[] },
  pause: null as Heartbeat.Pause | null,
  lastLog: '',
  winAc: { at: 0, onAc: null as boolean | null },
  askedName: false,
};
function heartbeatTarget(): Heartbeat.Target | null {
  const id = cloudIdentity();
  const local =
    INST.test && !env('CC_BRAIN_PORT') ? null : { url: `http://127.0.0.1:${String(BRAIN_PORT)}`, token: brainToken() };
  return Heartbeat.target({ identity: id ? id.conf : null, local, hostName: Devices.hostName() });
}
function fixWslInterop(): void {
  if (!isWsl()) return;
  WslHost.applyInteropFix({
    readdir: (dir) => fs.readdirSync(dir),
    read: (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
    exists: (file) => fs.existsSync(file),
    env: process.env,
    tmuxSet: (key, value) => {
      tmuxSync(['set-environment', '-g', key, value]);
    },
  });
}
fixWslInterop();
function wslWindowEnv(): string[] {
  if (!isWsl()) return [];
  fixWslInterop();
  return WslHost.tmuxEnvArgs(process.env);
}
function runPower(cmd: string, args: string[], timeout: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (e, out) => {
      resolve(e ? null : out);
    });
  });
}
async function onAcPower(): Promise<boolean | null> {
  const probe = Heartbeat.acProbe(process.platform, IS_WSL);
  if (probe === 'pmset') return Heartbeat.onAcPower(await runPower('pmset', ['-g', 'batt'], 5000));
  if (probe === null) return null;
  const now = Date.now();
  if (now - beat.winAc.at < WslHost.AC_EVERY_MS) return beat.winAc.onAc;
  if (probe === 'wsl') fixWslInterop();
  const [cmd, args] = WslHost.batteryCmd(probe === 'windows');
  beat.winAc = { at: now, onAc: WslHost.onAcFromBattery(await runPower(cmd, args, WslHost.TIMEOUT_MS)) };
  return beat.winAc.onAc;
}
const agentQuotas = new AgentQuotas(INST.home, { home: HOME, env: process.env, which: findBin });
const agentReports = new AgentReports(Agents.providers, undefined, (id) => agentQuotas.report(id));
const AGENT_ORDER_FILE = path.join(INST.home, 'agent-order.json');
function agentChoice(wanted: string, explicit: boolean, elsewhere: boolean): Failover.Choice | null {
  const reports = reportsNow();
  if (!reports.some((r) => r.id === wanted)) return null;
  return Failover.chooseAgent({
    wanted,
    explicit,
    order: readOrder(AGENT_ORDER_FILE),
    now: Date.now(),
    local: { device: LOCAL_DEVICE, reports },
    others: elsewhere
      ? pickDevices().map((d) => ({ device: d.name, online: d.online, helper: d.helper, reports: d.reports }))
      : [],
  });
}
function startable(
  rid: string,
  agent: string,
  explicit: boolean,
  ownApp: boolean,
): { agent: string; device: string; reason: string } | null {
  const c = agentChoice(agent, explicit, ownApp);
  if (c === null) return { agent, device: '', reason: '' };
  if (!c.ok) {
    setRoute(rid, { status: 'error', error: c.error, reason: c.error });
    return null;
  }
  return { agent: c.agent, device: c.device, reason: c.switched ? c.reason : '' };
}
function reportsNow(): AgentReport[] {
  const list = agentReports.now();
  void agentQuotas.refresh(Agents.providers(), list);
  return list;
}
function heartbeatLog(text: string): void {
  if (text === beat.lastLog) return;
  beat.lastLog = text;
  console.log('heartbeat: ' + text);
}
async function sendHeartbeat(now: number = Date.now()): Promise<void> {
  if (env('CC_PANEL_NO_BRAIN') || env('CC_PANEL_NO_HEARTBEAT')) return;
  const t = heartbeatTarget();
  if (!t) return;
  const key = `${t.url} ${Devices.hash(t.token)}`;
  if (Heartbeat.paused(beat.pause, key, now)) return;
  if (t.device !== undefined && !LOCAL_DEVICE && !beat.askedName) {
    beat.askedName = true;
    await brainUp();
  }
  const device = t.device === undefined ? undefined : Heartbeat.deviceName(LOCAL_DEVICE, t.device);
  const live = snapshot.sessions.filter((x) => x.running);
  const folders = live.map((x) => x.folder);
  const scanKey = Heartbeat.rescan(beat.projects, folders, now);
  if (scanKey !== null)
    beat.projects = { at: now, key: scanKey, list: Heartbeat.findProjects(HOME, [...new Set(folders)]) };
  const hb = Heartbeat.build({
    role: setupState()['role'] === 'helper' ? 'helper' : 'main',
    onAc: await onAcPower(),
    load: os.loadavg()[0] ?? 0,
    cpus: os.cpus().length,
    sessionStates: live.map((x) => x.state),
    projects: beat.projects.list,
    agents: await agentReports.get().then((list) => {
      void agentQuotas.refresh(Agents.providers(), list);
      return list;
    }),
    version: THOTH_VERSION,
    commit: OWN_BUILD.commit,
    os: Setup.thisSystem(IS_WSL),
    canConfirm: canConfirmHere(),
  });
  const target: BrainTarget = { cloud: true, url: new URL(t.url), token: t.token };
  try {
    const r = await brainRequest('POST', '/api/heartbeat', device === undefined ? hb : { ...hb, device }, {
      target,
      timeout: 15000,
    });
    if (r.status === 200) takeBrainName(asText(asObj(r.json)?.['device']), device === undefined);
    const wait = Heartbeat.waitAfter(r.status);
    beat.pause = wait ? { key, until: now + wait } : null;
    if (r.status === 404)
      heartbeatLog(`the brain at ${target.url.host} has no heartbeat API (an older brain); trying again in 10 minutes`);
    else if (wait)
      heartbeatLog(`the brain at ${target.url.host} refused (${String(r.status)}); trying again in an hour`);
    else heartbeatLog(r.status === 200 ? `sent to ${target.url.host}` : `the brain answered ${String(r.status)}`);
  } catch (error) {
    heartbeatLog(`cannot reach the brain at ${target.url.host}: ${errMsg(error)}`);
  }
}
function takeBrainName(name: string, deviceToken: boolean): void {
  if (!DeviceName.validBrainName(name, deviceToken)) return;
  const id = deviceToken ? cloudIdentity() : null;
  const conf = DeviceName.withBrainName(id ? id.conf : null, name);
  if (id && conf) {
    try {
      Setup.writeSecret(id.file, conf);
    } catch (error) {
      console.log(`device name: ${id.file} not written: ${errMsg(error)}`);
    }
    console.log(`device name: the brain calls this computer '${name}' (was '${confDevice(id.conf)}')`);
  }
  try {
    const s = DeviceName.setupWithName(setupState(), name);
    if (s) Setup.save(INST.home, s);
  } catch (error) {
    console.log(`device name: setup.json not written: ${errMsg(error)}`);
  }
  if (LOCAL_DEVICE !== name) console.log(`device name: this computer is '${name}' (the brain's name for it)`);
  LOCAL_DEVICE = name;
  nameCache = { at: 0, name: '' };
}
let heartbeatRunning = false;
function heartbeatTick(): void {
  if (heartbeatRunning) return;
  heartbeatRunning = true;
  void sendHeartbeat().finally(() => {
    heartbeatRunning = false;
  });
}
setInterval(heartbeatTick, Heartbeat.EVERY_MS).unref();
setTimeout(heartbeatTick, 3000).unref();

interface Handoff {
  id: string;
  status: string;
  result?: string;
  target_path?: string;
}
async function handoffRoute(rid: string, device: string, sid: string, text: string): Promise<void> {
  let here: ReturnType<typeof Copies.newestHere> = null;
  try {
    here = Copies.newestHere(
      (await brainCall('GET', `/api/session?sid=${encodeURIComponent(sid)}&count=1`)) as Parameters<
        typeof Copies.newestHere
      >[0],
      LOCAL_DEVICE,
    );
  } catch {}
  const hereSid = here?.['sid'];
  const hereCwd = asText(here?.['cwd']);
  if (here && isSid(hereSid) && isDir(hereCwd)) {
    const open = snapshot.sessions.find((x) => x.sid === hereSid);
    const id = open
      ? open.id
      : (
          await newSession({
            folder: hereCwd,
            sid: hereSid,
            name: (asText(here['title']) || path.basename(hereCwd)).slice(0, 30),
            agent: agentOf(here['agent']),
          })
        ).id;
    await poll();
    setRoute(rid, {
      decided: 'auto-resume',
      reason: `The session ${hereSid.slice(0, 8)} on ${device} has its newest copy on this computer too, so it is resumed here (no handoff).`,
    });
    await deliver(id, text, rid);
    return;
  }
  setRoute(rid, { status: 'handing-off', targetName: device });
  const started = asObj(
    await brainCall('POST', '/api/handoff', {
      device,
      sid,
      run: 'panel',
      panel_url: `http://${HOST}:${String(PORT)}`,
      notes: `The user asked: ${text}`,
    }),
  );
  const hid = asText(started?.['id']);
  if (!hid) throw new Error(asText(started?.['error']) || 'brain did not start the handoff');
  setRoute(rid, { handoffId: hid });
  for (let i = 0; i < 300; i++) {
    await sleep(2000);
    const list = (await brainCall('GET', '/api/handoffs?limit=30')) as Handoff[] | null;
    const h = (list ?? []).find((x) => x.id === hid);
    if (!h || h.status === 'running' || h.status === 'prepared') continue;
    let res: { panel_session?: string; result?: string } = {};
    try {
      res = JSON.parse(h.result ?? '{}') as typeof res;
    } catch {}
    const panelSession = res.panel_session ?? '';
    if (h.status !== 'ran' || !panelSession)
      throw new Error('handoff failed: ' + (res.result ?? h.result ?? '').slice(0, 300));
    await poll();
    const s = snapshot.sessions.find((x) => x.id === panelSession);
    setRoute(rid, {
      status: 'queued',
      decided: 'auto-handoff',
      target: panelSession,
      targetName: s ? s.name : 'handoff',
      reason: `${device} → ${LOCAL_DEVICE || 'this Mac'}: code copied to ${String(h.target_path)}; Claude gets the handoff after you approve the folder.`,
    });
    return;
  }
  throw new Error('handoff took too long');
}

function queuedCount(id: string): number {
  const s = snapshot.sessions.find((x) => x.id === id);
  let own = 0;
  if (s && (s.state === 'working' || s.state === 'needs') && isSid(s.sid)) {
    own = Agents.provider(s.agent).ownQueue?.(s.sid, s.folder) ?? 0;
  }
  return (pending.get(id) ?? []).length + own;
}

async function newWithBrief(
  rid: string,
  {
    folder,
    name,
    text,
    sources = [],
    patch: patchIn = {},
    agent = Agents.defaultProvider().id,
    named = '',
    sender = { needs: false, why: '' },
    project = folder,
    ownApp = false,
    check = null,
  }: {
    folder: string;
    name?: string;
    text: string;
    sources?: Session[];
    patch?: RoutePatch;
    agent?: string;
    named?: string;
    sender?: DevicePick.Sender;
    project?: string;
    ownApp?: boolean;
    check?: { explicit: boolean } | null;
  },
): Promise<void> {
  const pick = chooseDevice(named, project, agent, sender);
  const sessionName = taskName(name, text);
  await RemoteNew.startRouted({
    device: pick.device,
    peer: pick.device ? peerSet.get(pick.device)?.view() : undefined,
    ownApp,
    code: RemoteNew.routedCode({
      project,
      defaultFolder: defaultFolder(),
      isDir,
      isGit: (f) => gitRemoteOf(f) !== null,
      named: pick.rule === 'named',
      helperRemote:
        pickDevices()
          .flatMap((d) => d.projects)
          .find((p) => p.path === project && p.remote !== '')?.remote ?? '',
      device: pick.device,
    }),
    remote: (code) => {
      const r = startRemoteNew(
        {
          device: pick.device,
          agent,
          name: sessionName,
          text: RemoteNew.routedText(pick.device, text),
          folder: 'folder' in code ? code.folder : '',
          context_from: sources.map((x) => x.id),
        },
        'remote' in code ? code.remote : '',
      );
      setRoute(rid, { ...patchIn, ...deviceNote(pick, patchIn.reason), ...RemoteNew.sentPatch(r.id, r.name) });
      return r;
    },
    local: async (fallback) => {
      let here = agent;
      let why = '';
      if (check) {
        const c = agentChoice(agent, check.explicit, false);
        if (c && !c.ok) {
          setRoute(rid, { ...patchIn, status: 'error', error: c.error, reason: c.error });
          return;
        }
        if (c?.switched === true) {
          here = c.agent;
          why = `${c.reason} `;
        }
      }
      const base = { ...patchIn, ...(here === agent ? {} : { agent: here }) };
      const patch = { ...base, ...deviceNote(pick, `${why}${patchIn.reason ?? ''}`.trim(), fallback) };
      const id = await createWindow({ name: sessionName, folder, sid: '', run: true, agent: here });
      await poll();
      if (sources.length && text) setRoute(rid, { ...patch, status: 'briefing', folder });
      const { message, briefFrom } = await withBackground(text, sources);
      setRoute(rid, { ...patch, status: 'queued', folder, briefFrom });
      await deliver(id, message, rid);
    },
  });
}

function chooseDevice(named: string, project: string, agent: string, sender: DevicePick.Sender): DevicePick.Pick {
  const local = snapshot.sessions.filter((x) => !Peer.isRemoteId(x.id));
  const cpus = os.cpus().length || 1;
  return DevicePick.pickDevice(
    DevicePick.inputFor({
      named,
      folder: project,
      here: isDir(project),
      remoteOf: gitRemoteOf,
      local: LOCAL_DEVICE,
      busy: DevicePick.localBusy(local.filter((x) => x.state === 'working').length, (os.loadavg()[0] ?? 0) / cpus),
      agent,
      devices: pickDevices(),
      needsSender: sender.needs,
      senderWhy: sender.why,
    }),
  );
}
function gitRemoteOf(folder: string): string | null {
  const config = Heartbeat.gitConfig(folder, Heartbeat.realFiles);
  return config === null ? null : Heartbeat.remoteFromConfig(config);
}
function deviceNote(p: DevicePick.Pick, reason: string | undefined, fallback = ''): RoutePatch {
  const n = DevicePick.routeNote(p, reason ?? '', fallback);
  return { deviceChoice: n.device, deviceRule: n.rule, reason: n.reason };
}

async function withBackground(text: string, sources: Session[]): Promise<{ message: string; briefFrom: string[] }> {
  if (!sources.length || !text) return { message: text, briefFrom: [] };
  const withDialogue = sources.map((s) => ({
    name: s.name,
    folder: s.folder,
    dialogue: isSid(s.sid) ? Agents.provider(s.agent).dialogue(s.sid, s.folder) : [],
  }));
  const brief = await Brief.runBrief(text, withDialogue);
  if (!brief) return { message: text, briefFrom: [] };
  const briefFrom = withDialogue.filter((s) => s.dialogue.length).map((s) => s.name);
  return { message: Brief.withBrief(text, brief, briefFrom), briefFrom };
}

interface NewSessionPrefs {
  folder?: string;
  agent?: string;
  ownApp?: boolean;
}
async function runDecision(
  rid: string,
  d: RouterDecision,
  textIn: string,
  dry: boolean,
  prefs: NewSessionPrefs = {},
): Promise<void> {
  let text = textIn;
  let newAgent = agentOf(d.agent);
  if (!agentAvailable(newAgent)) newAgent = Agents.defaultProvider().id;
  if (!has(d.agent) && d.action === 'new') {
    const busy = (d.context_from ?? [])
      .map((cid) => routable().find((x) => x.id === cid))
      .find(
        (x) => x !== undefined && x.folder === d.folder && router.isBusy(x, queuedCount(x.id), startGate.waiting(x.id)),
      );
    if (busy && agentAvailable(busy.agent)) newAgent = busy.agent;
  }
  if (
    typeof d.task === 'string' &&
    d.task.trim() &&
    d.task.trim().length >= Math.min(20, text.length * 0.3) &&
    d.task.trim() !== text.trim()
  ) {
    text = Attachments.keepAttachments(text, d.task.trim(), ATTACH_DIR);
    setRoute(rid, { task: text });
  }
  if (d.action === 'new' && has(d.folder) && !isDir(d.folder)) {
    const away = DevicePick.helperProject(d.folder, pickDevices(), LOCAL_DEVICE);
    d.folder = away
      ? DevicePick.localCopy(away, pickDevices(), localProjectFolders(), gitRemoteOf, isMainCheckout) || away
      : '';
  }
  let project = d.action === 'new' && has(d.folder) ? d.folder : '';
  let named = d.action === 'new' || d.action === 'send' || d.action === 'ask' ? (d.device ?? '') : '';
  const sender = DevicePick.senderOf(d);
  if (d.action === 'new' && (!has(d.folder) || !fs.existsSync(d.folder))) d.folder = defaultFolder();
  if (d.action === 'new') {
    const c = router.newSessionChoice(prefs, d.folder ?? '', newAgent);
    if (c.chosen && c.folder !== d.folder)
      d.reason = `${d.reason ?? ''} It starts in ${path.basename(c.folder)}, the folder you chose.`.trim();
    d.folder = c.folder;
    newAgent = c.agent;
    if (c.chosen || !project) project = c.folder;
  }
  let startCheck = { explicit: has(prefs.agent) };
  {
    const sendTo = d.action === 'send' ? routable().find((s) => s.id === d.target) : undefined;
    const ask = failoverAsk({
      action: d.action ?? '',
      sendTo: sendTo ? { agent: agentOf(sendTo.agent), remote: Peer.isRemoteId(sendTo.id) } : undefined,
      newAgent,
      chosenAgent: prefs.agent ?? '',
      routerAgent: d.agent ?? '',
      defaultAgent: Agents.defaultProvider().id,
    });
    if (ask) startCheck = { explicit: ask.explicit || has(prefs.agent) };
    const r = reroute(
      d,
      ask ? agentChoice(ask.wanted, ask.explicit, prefs.ownApp === true) : null,
      { agent: newAgent, device: named },
      sendTo,
      (f) => (fs.existsSync(f) ? f : defaultFolder()),
    );
    if (!r.ok) {
      setRoute(
        rid,
        dry ? { status: 'dry', error: r.error, reason: r.error } : { status: 'error', error: r.error, reason: r.error },
      );
      return;
    }
    if (r.switched) {
      Object.assign(d, r.decision);
      if (r.decision.target === undefined) delete d.target;
      newAgent = r.agent;
      named = r.device;
      if (sendTo) project = d.folder ?? '';
    }
  }
  const pool = routable();
  const target = pool.find((s) => s.id === d.target);
  const choices = [...new Set([d.target, ...(d.alternatives ?? [])])]
    .map((id) => pool.find((s) => s.id === id))
    .filter((s): s is Session => s !== undefined)
    .map((s) => ({ id: s.id, name: s.name }));
  const base: RoutePatch = {
    reason: d.reason ?? '',
    confidence: d.confidence,
    choices,
    folder: d.folder ?? '',
    newName: d.name ?? '',
    defaultFolder: defaultFolder(),
  };
  const contextFrom = [...new Set(d.context_from ?? [])]
    .map((id) => pool.find((s) => s.id === id))
    .filter((s): s is Session => s !== undefined)
    .slice(0, 3);
  if (dry) {
    setRoute(rid, {
      ...base,
      status: 'dry',
      agent: newAgent,
      action: d.action,
      target: d.target ?? '',
      targetName: target ? target.name : '',
      device: d.device ?? '',
      sid: d.sid ?? '',
      ...(d.action === 'new' ? deviceNote(chooseDevice(named, project, newAgent, sender), d.reason) : {}),
    });
    return;
  }
  if (
    d.action === 'handoff' &&
    !testScope &&
    has(d.device) &&
    has(d.sid) &&
    d.device !== LOCAL_DEVICE &&
    (d.confidence ?? 0) >= 0.75
  ) {
    setRoute(rid, { ...base, decided: 'handoff' });
    await handoffRoute(rid, d.device, d.sid, text);
  } else if (
    d.action === 'send' &&
    target &&
    (d.confidence ?? 0) >= 0.75 &&
    router.isBusy(target, queuedCount(target.id), startGate.waiting(target.id)) &&
    !testScope
  ) {
    const n = queuedCount(target.id);
    const why =
      target.state === 'working' && target.background !== true
        ? 'is still working'
        : target.state === 'starting'
          ? 'has not started yet'
          : `has ${String(n)} messages waiting`;
    const c = router.newSessionChoice(
      prefs,
      fs.existsSync(target.folder) ? target.folder : defaultFolder(),
      target.agent,
    );
    const folder = c.folder;
    const agent = c.agent;
    await newWithBrief(rid, {
      folder,
      name: has(d.name) && d.name !== target.name ? d.name : `${target.name} 2`,
      text,
      agent,
      sources: [target, ...contextFrom.filter((x) => x.id !== target.id)],
      named,
      sender,
      ownApp: prefs.ownApp === true,
      check: startCheck,
      patch: {
        ...base,
        decided: 'auto-new-busy',
        busy: target.id,
        agent,
        reason:
          `${target.name} ${why}, so a new session in ${path.basename(folder)} with its background. ${d.reason ?? ''}`.trim(),
      },
    });
  } else if (d.action === 'send' && target && (d.confidence ?? 0) >= 0.75) {
    setRoute(rid, { ...base, decided: 'auto' });
    await deliver(target.id, text, rid);
  } else if (
    d.action === 'new' &&
    !testScope &&
    has(d.folder) &&
    fs.existsSync(d.folder) &&
    (d.confidence ?? 0) >= 0.75
  ) {
    await newWithBrief(rid, {
      folder: d.folder,
      ...(d.name === undefined ? {} : { name: d.name }),
      text,
      agent: newAgent,
      sources: contextFrom,
      named,
      sender,
      project,
      ownApp: prefs.ownApp === true,
      check: startCheck,
      patch: { ...base, decided: 'auto-new', agent: newAgent },
    });
  } else if (!testScope) {
    const guess = router.unsureFolder(d, pool, defaultFolder(), (f) => isDir(f));
    const c = router.newSessionChoice(prefs, guess.folder, newAgent);
    const { folder, chosen } = c;
    const agent = c.agent;
    let why = '';
    if (chosen) why = ' (the folder you chose)';
    else if (guess.from !== null && guess.from !== '') why = ` (the project of ${guess.from})`;
    else if (guess.from === null) why = ' (the default folder)';
    await newWithBrief(rid, {
      folder,
      ...(d.name === undefined ? {} : { name: d.name }),
      text,
      sources: contextFrom,
      agent,
      named,
      sender,
      project: chosen ? folder : project || folder,
      ownApp: prefs.ownApp === true,
      check: startCheck,
      patch: {
        ...base,
        folder,
        decided: 'auto-new',
        agent,
        reason: `Not sure which session, so a new session in ${path.basename(folder)}${why}. ${d.reason ?? ''}`.trim(),
      },
    });
  } else {
    setRoute(rid, { ...base, status: 'ask' });
  }
}

function route(text: string, dry = false, prefs: NewSessionPrefs = {}): string {
  const rid = nextRouteId();
  routes.unshift({ id: rid, ts: Date.now(), text, status: 'routing' });
  setRoute(rid, {});
  void (async () => {
    try {
      await poll();
      const brain = !testScope && (await brainUp());
      if (!routable().length && !testScope && !brain) {
        const c = router.newSessionChoice(prefs, defaultFolder(), Agents.defaultProvider().id);
        const folder = c.folder;
        const s = startable(rid, c.agent, has(prefs.agent), false);
        if (!s) return;
        const agent = s.agent;
        const id = await createWindow({ name: taskName('', text), folder, sid: '', run: true, agent });
        await poll();
        setRoute(rid, {
          status: 'queued',
          decided: 'auto-new',
          folder,
          agent,
          reason: `${s.reason ? `${s.reason} ` : ''}No sessions yet, so a new session in ${path.basename(folder)}.`,
        });
        await deliver(id, text, rid);
        return;
      }
      const d = await router.runRouter(
        text,
        routerSessions(),
        recentFolders().map((f) => f.folder),
        {
          brainMcp: brain ? BRAIN_MCP : null,
          localDevice: LOCAL_DEVICE,
          defaultFolder: defaultFolder(),
          unavailable: Agents.providers()
            .filter((p) => !p.availability().available)
            .map((p) => p.id),
          devices: brain ? DevicePick.promptDevices(LOCAL_DEVICE, pickDevices()) : [],
        },
      );
      const plan = router.splitTasks(d, routable());
      const only = plan.length === 1 ? plan[0] : undefined;
      if (only) {
        await runDecision(rid, only, text, dry, prefs);
        return;
      }
      const n = plan.length;
      const parts: RouteRecord[] = plan.map((t, i) => ({
        id: nextRouteId(),
        ts: Date.now(),
        text: t.task ?? '',
        status: 'routing',
        parent: rid,
        part: `${String(i + 1)}/${String(n)}`,
      }));
      routes.splice(routes.findIndex((x) => x.id === rid) + 1, 0, ...parts);
      setRoute(rid, {
        status: dry ? 'dry' : 'split',
        tasks: parts.map((p) => p.id),
        reason: `Split into ${String(n)} tasks. ${d.reason ?? ''}`.trim(),
        ...(dry
          ? {
              plan: plan.map((t) => ({
                action: t.action,
                target: t.target ?? '',
                folder: t.folder ?? '',
                name: t.name ?? '',
                agent: t.agent ?? '',
                context_from: t.context_from ?? [],
                task: t.task,
                confidence: t.confidence,
                reason: t.reason,
              })),
            }
          : {}),
      });
      await Promise.all(
        parts.map((p, i) => {
          const t = plan[i];
          if (!t) return Promise.resolve();
          return runDecision(p.id, t, t.task ?? '', dry, prefs).catch((e: unknown) => {
            console.error(`route ${p.id} failed:`, errStack(e));
            setRoute(p.id, { status: 'error', error: errMsg(e) });
          });
        }),
      );
    } catch (e) {
      console.error(`route ${rid} failed:`, errStack(e));
      setRoute(rid, { status: 'error', error: errMsg(e) });
    }
  })();
  return rid;
}

function requireAgent(agent: unknown): void {
  const a = Agents.provider(agent).availability();
  if (!a.available) throw fail(a.reason ?? '');
}
const agentAvailable = (agent: unknown): boolean => Agents.provider(agent).availability().available;
function agentsView(): object[] {
  return Agents.providers().map((p) => {
    const c = p.availability();
    const d = agentReports.detection(p);
    return {
      id: p.id,
      name: p.name,
      available: c.available,
      ...(has(c.reason) ? { reason: c.reason } : {}),
      ...(has(c.version) ? { version: c.version } : {}),
      ...(d ? { signedIn: d.loggedIn, plan: d.plan } : {}),
    };
  });
}

interface HistoryItem {
  sid: string;
  mtime: number;
  title: string;
  first: string;
  agent: string;
}
function history(folder: string): HistoryItem[] {
  const all: HistoryItem[] = [];
  for (const p of Agents.providers()) {
    try {
      all.push(
        ...p.history(folder).map((h) => ({ sid: h.sid, mtime: h.mtime, title: h.title, first: h.first, agent: p.id })),
      );
    } catch {}
  }
  return all.sort((a, b) => b.mtime - a.mtime).slice(0, 30);
}
const closedScan = Closed.cachedScan(
  () =>
    Closed.scan(
      recentFolders().map((f) => f.folder),
      Agents.providers().map((p) => ({
        id: p.id,
        history: (folder: string) => p.history(folder),
        ...(p.newestSid ? { newest: p.newestSid } : {}),
      })),
    ),
  { key: () => openSids().sort().join(',') },
);
function openSids(): string[] {
  return snapshot.sessions.map((s) => s.sid).filter(Boolean);
}
async function closedSessions(): Promise<Closed.ClosedItem[]> {
  await poll();
  return Closed.withoutOpen(closedScan(), new Set(openSids()));
}
function isMainCheckout(folder: string): boolean {
  try {
    return fs.statSync(path.join(folder, '.git')).isDirectory();
  } catch {
    return false;
  }
}

function localProjectFolders(): string[] {
  const mine = snapshot.sessions.filter((s) => !s.id.startsWith('r:')).map((s) => s.folder);
  const scanned = beat.projects.list.length ? beat.projects.list : Heartbeat.findProjects(HOME, [...new Set(mine)]);
  return DevicePick.localFolders(
    mine,
    recentFolders().map((f) => f.folder),
    scanned.map((p) => p.path),
  );
}

function recentFolders(): { folder: string; mtime: number }[] {
  const res = new Map<string, number>();
  for (const p of Agents.providers())
    for (const { folder: cwd, mtime } of p.recentFolders?.() ?? []) {
      if (!cwd || isTempFolder(cwd)) continue;
      if (INST.test && guardedFolder(cwd)) continue;
      if (!fs.existsSync(cwd)) continue;
      const seen = res.get(cwd);
      if (seen === undefined || seen < mtime) res.set(cwd, mtime);
    }
  return [...res.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([folder, mtime]) => ({ folder, mtime }));
}

async function findSession(id: unknown): Promise<Session | undefined> {
  await poll();
  return snapshot.sessions.find((s) => s.id === id);
}

type SetupState = ReturnType<typeof Setup.load>;
const cloudLater = (s: SetupState): Record<string, number> => (asObj(s['cloudLater']) ?? {}) as Record<string, number>;
function setupState(): SetupState {
  const s = Setup.load(INST.home);
  if (
    !s.done &&
    !fs.existsSync(path.join(INST.home, 'setup.json')) &&
    ['sessions.conf', 'routes.json'].some((f) => fs.existsSync(path.join(INST.home, f)))
  ) {
    s.done = true;
    s.step = 5;
    s['migrated'] = true;
    Setup.save(INST.home, s);
  }
  if (Setup.migrateRole(s)) Setup.save(INST.home, s);
  const id = s['left'] === undefined ? null : deviceIdentity();
  if (id && Setup.rejoined(s, id.hub, id.token)) Setup.save(INST.home, s);
  return s;
}
async function setupView(s = setupState()): Promise<object> {
  const loc = deviceIdentity();
  const cloud = loc ? await cloudSetupView(s, loc.hub) : null;
  let brainOk: boolean | null;
  if (cloud) brainOk = cloud.up;
  else if (env('CC_PANEL_NO_BRAIN')) brainOk = null;
  else brainOk = await brainUp().catch(() => false);
  return {
    ...Devices.publicView(s),
    keepOn: { ack: s.keepOn, check: Setup.keepOnCheck() },
    checks: Setup.checks({
      brainUp: brainOk,
      otherDevices: s.devices.some((d) => d.self !== true),
      cloudHost: cloud ? cloud.host : '',
    }),
    local: s.devices.find((d) => d.self === true)?.name,
    cloud,
    create: createView(),
    asking: loc ? null : waitingJoin(),
    joinNotice: loc ? '' : joinNotice,
    confirmBlock: confirmBlock(),
  };
}
function waitingJoin(): { hub: string; device: string; digits: string; since: number } | null {
  const j = ThothSetup.joinState(INST.home, AGENT_DEVICE_FILE);
  if (j.state !== 'pending') return null;
  return {
    hub: j.hub,
    device: j.device,
    digits: j.digits ?? '',
    since: SetupJoin.askedAt(ThothSetup.deviceFile(INST.home)),
  };
}
let joinNotice = '';
const asker = new SetupJoin.Asker<SetupJoin.Step>(async (hub) => {
  const agent = ThothSetup.agentRunner(ROOT, INST.home);
  const deps: ThothSetup.Deps = {
    home: INST.home,
    agentFile: AGENT_DEVICE_FILE,
    health: ThothSetup.health,
    agent,
    refused: ThothSetup.refused,
    fromPage: true,
  };
  const r = await SetupJoin.step(hub, {
    setup: (h) => ThothSetup.setup({ join: '', hub: h, name: '', wait: 0, connect: '' }, deps),
    wait: () => agent(['wait'], { CC_DEVICE_WAIT_SECS: '0.1', CC_DEVICE_POLL_SECS: '0.1' }),
    state: () => ThothSetup.joinState(INST.home, AGENT_DEVICE_FILE),
    clear: () => {
      fs.rmSync(ThothSetup.deviceFile(INST.home), { force: true });
    },
    joined: (h) => {
      joinedCloud(new URL(h).host);
    },
  });
  joinNotice = SetupJoin.noticeOf(r);
  return r;
});
function joinedCloud(host: string): void {
  joinNotice = '';
  const s = setupState();
  Setup.setCloud(s, host);
  delete s['cloudSelfError'];
  Setup.save(INST.home, s);
  ensureBrainEvents();
  syncDeviceListener();
  void pushSelf();
}
function joinDeps(): SetupJoin.JoinDeps {
  return {
    leftHub,
    joinedHub: () => {
      const c = cloudDevice();
      return c ? (c.hub ?? '') : null;
    },
    waiting: () => waitingJoin() !== null,
    connect: async (link) => await actions['setupCloudConnect']?.({ link }),
    ask: (hub) => asker.ask(hub),
    view: () => setupView(),
    fail: (message) => fail(message),
  };
}
setInterval(() => {
  if (waitingJoin() && !cloudDevice()) void asker.ask('').catch(() => undefined);
}, 10_000).unref();
async function cloudSetupView(
  s: SetupState,
  hub: string,
): Promise<{ host: string; up: boolean } & Record<string, unknown>> {
  const host = new URL(hub).host;
  const me = cloudDevice();
  const view = {
    host,
    url: hub,
    up: false,
    error: '' as string | undefined,
    commands: Devices.cloudCommands(hub),
    self: {
      device: confDevice(me),
      joined: !!me,
      push: selfPush.last,
      pushing: selfPush.running,
    },
  };
  let devices: ReturnType<typeof Devices.cloudView> | null = null;
  const at = joinsGen.now();
  try {
    const r = await brainRequest('GET', '/api/devices', null, { timeout: 15000 });
    const list = deviceArray(r.json);
    if (r.status === 200 && list) {
      view.up = true;
      if (me) LOCAL_DEVICE = confDevice(me);
      devices = Devices.cloudView(list, { later: cloudLater(s), selfName: confDevice(me) });
      for (const d of list) if (has(d.id) && has(d.name)) deviceNames.set(d.id, d.name);
      setJoins(Joins.fromLists(devices), at);
    } else
      view.error =
        r.status === 401 || r.status === 403
          ? "The cloud brain refused this computer's key (it may have been removed from the brain)."
          : `The cloud brain answered with an error (${String(r.status)}).`;
  } catch (e) {
    view.error = Devices.connectError(Devices.errorKind(errCode(e)), host).error;
  }
  const rec = view.up ? await recovery.state(hub, recoveryBrain) : 'unknown';
  const cmd = recovery.command(hub);
  const recMore = { recoveryId: recovery.id(hub), ...(cmd === undefined ? {} : { recoveryCommand: cmd }) };
  return { ...view, ...devices, recovery: rec, ...recMore };
}
let joins: Joins.JoinRequest[] = [];
const joinsGen = new Joins.Gen();
const JOIN_NOTICES_FILE = path.join(INST.home, 'join-notices.json');
const savedNotices = readJson(JOIN_NOTICES_FILE);
const joinNotices = new Joins.Notices(
  (Array.isArray(savedNotices) ? (savedNotices as unknown[]) : []).map(String),
  (ids) => {
    try {
      fs.writeFileSync(JOIN_NOTICES_FILE, JSON.stringify(ids));
    } catch {}
  },
);
function announceJoins(): void {
  const open = [...stateClients].filter((ws) => ws.readyState === 1);
  for (const join of joinNotices.take(joins, open.length > 0)) {
    const msg = JSON.stringify({ type: 'joinNotice', join });
    for (const ws of open) ws.send(msg);
  }
}
function setJoins(list: Joins.JoinRequest[], at: number): void {
  if (!joinsGen.fresh(at)) return;
  if (Joins.key(list) !== Joins.key(joins)) {
    joins = list;
    broadcast();
  }
  announceJoins();
}
const brainEvents = new BrainEvents({
  target: () => {
    const t = deviceTarget();
    return t ? { url: t.url, token: t.token } : null;
  },
  onRefused: () => {
    peerFetch.skipUntil = 0;
    void syncPeers();
  },
  onDevices: (list) => {
    lastDevices = list;
    showPushedJoins();
    devicePush.push(list);
  },
  log: (msg) => {
    console.log(`brain events: ${msg}`);
  },
});
let lastDevices: unknown[] = [];
let laterTimer: NodeJS.Timeout | null = null;
function showPushedJoins(): void {
  const later = cloudLater(setupState());
  setJoins(
    Joins.fromLists(Devices.cloudView(lastDevices, { later, selfName: confDevice(cloudDevice()) })),
    joinsGen.now(),
  );
  if (laterTimer) clearTimeout(laterTimer);
  const wake = Joins.laterWake(later);
  laterTimer = wake === null ? null : setTimeout(showPushedJoins, wake + 50);
  laterTimer?.unref();
}
let brainEventsKey: string | null = null;
function ensureBrainEvents(): void {
  const t = deviceTarget();
  const key = t ? `${t.url.toString()}\u0000${t.token}` : '';
  if (key === brainEventsKey) return;
  brainEventsKey = key;
  if (!t) {
    lastDevices = [];
    setJoins([], joinsGen.now());
  }
  brainEvents.start();
}
setTimeout(ensureBrainEvents, 0).unref();
setInterval(ensureBrainEvents, 30_000).unref();
type ConnectLink = NonNullable<ReturnType<typeof Setup.parseConnectLink>>;
type ConnectProblem = ReturnType<typeof Devices.connectError>;
async function checkCloudLink(link: unknown): Promise<{ fail: ConnectProblem } | { ok: ConnectLink }> {
  const p = Setup.parseConnectLink(link);
  if (!p) return { fail: Devices.connectError('link') };
  const target = { cloud: true, url: new URL(p.url), token: '' };
  try {
    const h = await brainRequest('GET', '/api/health', null, { target, timeout: 15000 });
    if (h.status !== 200 || asObj(h.json)?.['ok'] !== true) return { fail: Devices.connectError('notbrain', p.host) };
  } catch (e) {
    return { fail: Devices.connectError(Devices.errorKind(errCode(e)), p.host) };
  }
  return { ok: p };
}
function joinWorld(): FirstDevice.JoinWorld {
  return {
    home: INST.home,
    agentFile: AGENT_DEVICE_FILE,
    post: (url, body) => {
      const u = new URL(url);
      return brainRequest('POST', u.pathname, body, { target: { cloud: true, url: new URL(u.origin), token: '' } });
    },
    get: (url, token) => {
      const u = new URL(url);
      return brainRequest('GET', u.pathname, null, { target: { cloud: true, url: new URL(u.origin), token } });
    },
  };
}
let machineIdCache: string | null = null;
function machineIdOnce(): string {
  machineIdCache ??= MachineId.machineId();
  return machineIdCache;
}
function joinMe(s: SetupState, name?: string): FirstDevice.Me {
  const self = s.devices.find((d) => d.self === true);
  const own = self?.name !== undefined && self.name !== '' ? self.name : Devices.hostName();
  return { name: name ?? own, os: self?.os, host: os.hostname(), machine: machineIdOnce() };
}
function createWorld(): CreateBrain.World {
  return {
    ...joinWorld(),
    me: joinMe(setupState()),
    health: (url) =>
      brainRequest('GET', '/api/health', null, {
        target: { cloud: true, url: new URL(url), token: '' },
        timeout: 5000,
      }),
  };
}
let createRun: Promise<CreateBrain.View> | null = null;
let createLast: CreateBrain.View | null = null;
function checkCreate(): Promise<CreateBrain.View> {
  if (createRun) return createRun;
  const p = (async (): Promise<CreateBrain.View> => {
    const v = await CreateBrain.check(createWorld());
    createLast = v.state === 'waiting' || v.state === 'refused' ? v : null;
    if (v.state === 'joined') {
      const s = setupState();
      Setup.setCloud(s, v.host ?? '');
      delete s['cloudSelfError'];
      Setup.save(INST.home, s);
      ensureBrainEvents();
      syncDeviceListener();
      void pushSelf();
      const hub = cloudDevice()?.hub;
      if (hub !== undefined) recovery.start(hub);
      console.log(`create cloud brain: joined ${v.host ?? ''} as the first device (${v.device ?? ''})`);
    }
    return v;
  })().finally(() => {
    createRun = null;
  });
  createRun = p;
  return p;
}
function createView(): CreateBrain.View {
  const v = CreateBrain.view(CreateBrain.readPending(INST.home));
  return v.state !== 'none' && createLast ? { ...v, ...createLast } : v;
}
setInterval(() => {
  if (CreateBrain.readPending(INST.home) && CreateBrain.autoCheck(createLast))
    void checkCreate().catch(() => undefined);
}, 10_000).unref();
const recovery = new CreateBrain.Recovery();
const recoveryBrain: CreateBrain.RecoveryBrain = {
  get: async () => {
    const r = await brainRequest('GET', '/api/recovery-key', null, { timeout: 8000 });
    const j = asObj(r.json);
    return r.status === 200 && j ? { set: j['set'] === true, hash: asText(j['hash']) } : null;
  },
  post: (hash) => brainRequest('POST', '/api/recovery-key', { hash }),
};
const replyError = (r: BrainReply, withWord = false): string =>
  asText(asObj(r.json)?.['error']) || (withWord ? `status ${String(r.status)}` : String(r.status));
const isDir = (f: string): boolean => {
  try {
    return fs.statSync(f).isDirectory();
  } catch {
    return false;
  }
};
async function setupOutsideView(): Promise<object> {
  await scanElsewhere();
  const s = setupState();
  let brain: object | null = null;
  if (!env('CC_PANEL_NO_BRAIN')) {
    const t = brainTarget();
    try {
      const list = deviceArray(await brainCall('GET', '/api/devices'));
      if (!list) throw new Error('refused');
      brain = {
        up: true,
        cloud: t.cloud,
        devices: SetupOutside.brainDevices(
          s.devices,
          list.filter((d) => !has(d.status) || d.status === 'approved'),
        ),
      };
    } catch {
      brain = t.cloud
        ? {
            up: false,
            cloud: true,
            error: `Your cloud brain at ${t.url.host} does not answer.`,
            fix: 'Check that the server is switched on, then reload this page.',
          }
        : {
            up: false,
            error: 'The brain is not answering on this computer.',
            fix: `Start it: ${python().display} brain/brain.py serve`,
          };
    }
  }
  const titleOf = (folder: string, sid: string): string => {
    try {
      for (const p of Agents.providers()) {
        const t = p.info(sid, folder);
        if (t) return t.title || t.prompt;
      }
      return '';
    } catch {
      return '';
    }
  };
  return {
    brain,
    outside: SetupOutside.outsideList(elsewhere, { exists: isDir, titleOf, home: HOME }),
    inPanel: snapshot.sessions.length,
  };
}
async function deviceList(): Promise<object[] | null> {
  let list: BrainDevice[] | null;
  try {
    list = deviceArray(await brainCall('GET', '/api/devices'));
  } catch {
    return null;
  }
  if (!list) return null;
  return Devices.deviceRows(list, {
    cloud: deviceIdentity() !== null,
    setupDevices: setupState().devices,
    now: Date.now(),
  });
}
type Body = Record<string, unknown>;
function setupChange(fn: (s: SetupState, b: Body) => void): (body: Body) => Promise<object> {
  return async (body) => {
    const s = setupState();
    try {
      fn(s, body);
    } catch (e) {
      throw fail(errMsg(e));
    }
    Setup.save(INST.home, s);
    return setupView(s);
  };
}

const LOCAL_ONLY = new Set([
  'setupJoin',
  'setupJoinCheck',
  'setupJoinCancel',
  'setupCreateBrain',
  'setupCreateBrainCheck',
  'setupCreateBrainCancel',
  'setupRecoveryMake',
  'setupRecoveryKey',
  'setupRecoverySaved',
  'setupRecoveryCancel',
  'pairPhone',
  'pairPhoneOff',
  'pairPhoneStatus',
  'pairPhoneReload',
  'pairRelayOff',
  'pairRelayOn',
  'speechSet',
  'speechClear',
]);
function relayView(): object {
  const st = relayClient.status;
  const c = RelayConfig.readConfig(INST.home);
  return {
    url: c ? c.url : '',
    open: c?.open === true,
    state: c ? st.state : 'off',
    reason: c ? st.reason : '',
    error: c ? st.error : '',
    retryAt: c ? st.retryAt : 0,
    off: RelayConfig.isOff(INST.home),
    canTurnOn: !c && !!(RelayConfig.isOff(INST.home) || RelayConfig.defaultUrl()),
  };
}
async function pairView(): Promise<object> {
  const p = Pairing.pairing(INST.home, { port: Number(env('CC_PANEL_REMOTE_PORT') || PORT), name: thisComputer() });
  syncRemote();
  return {
    on: true,
    reachable: p.reachable,
    link: p.link,
    name: p.name,
    hosts: p.hosts,
    port: p.port,
    pin: p.pin,
    wifi: p.lan.length > 0,
    tailscale: p.tailscale.length > 0,
    relay: p.relay ? p.relay.url : null,
    relayState: relayClient.status.state,
    relayInfo: relayView(),
    phoneSeen: remote.phoneSeen,
    firewall: Pairing.firewallView(await Firewall.blocksNode({ maxAge: 0 }), p),
    ...(p.reachable
      ? {}
      : { message: `${Pairing.NO_NETWORK} ${Pairing.NO_NETWORK_FIX}, then try again.` }),
  };
}
async function setupCloudCode(nameIn: unknown): Promise<{
  code: string;
  device: string;
  expires: number;
  hub: string;
  commands: ReturnType<typeof Devices.cloudCommands>;
}> {
  const loc = deviceIdentity();
  if (!loc) throw new Error('This computer has not joined a cloud brain');
  const name = asText(nameIn).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name))
    throw new Error(`Computer name "${name}" is not allowed: use small letters, digits and "-" (up to 31)`);
  const r = await brainRequest('POST', '/api/codes', { device_name: name });
  const rj = asObj(r.json);
  const code = asText(rj?.['code']);
  if (r.status !== 200 || !code) throw new Error(`The cloud brain did not make a code: ${replyError(r, true)}`);
  const expires = Number(rj?.['expires'] ?? 0) || Date.now() + Devices.CODE_TTL;
  return {
    code,
    device: name,
    expires: expires < 1e12 ? expires * 1000 : expires,
    hub: loc.hub,
    commands: Devices.cloudCommands(loc.hub, code, name),
  };
}
interface NewSessionArgs {
  ownApp?: boolean;
  folder?: unknown;
  sid?: unknown;
  name?: unknown;
  mcp?: unknown;
  agent?: unknown;
  fork?: unknown;
}
async function newSession({
  ownApp = false,
  folder,
  sid,
  name,
  mcp,
  agent,
  fork,
}: NewSessionArgs): Promise<{ id: string; already?: boolean }> {
  if (typeof folder !== 'string' || !folder) throw new Error('Folder not found');
  const blocked = await folderBlockedText(folder);
  if (blocked) throw new Error(blocked);
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error('Folder not found');
  if (truthy(sid) && !isSid(sid)) throw new Error('Bad session id');
  const sidText = isSid(sid) ? sid : '';
  if (!Agents.validChoice(agent)) throw new Error('Unknown agent');
  const label = (asText(name) || path.basename(folder)).slice(0, 30);
  const cli = agentOf(agent);
  if (sidText && !Agents.validSid(Agents.provider(cli), sidText)) throw new Error('Bad session id');
  const trustHere = (): void => {
    if (ownApp) Trust.trustBeforeStart(Agents.provider(cli), folder, console.log);
  };
  if (fork === true) {
    if (!sidText) throw new Error('Fork needs the conversation to copy');
    const prov = Agents.provider(cli);
    if (!prov.can.fork) throw new Error(`${agentLabel(cli)} cannot fork a conversation`);
    requireAgent(cli);
    const point = prov.forkPoint ? { parent: sidText, upTo: prov.forkPoint(sidText) } : null;
    trustHere();
    const id = await createWindow({ name: label, folder, run: true, agent: cli, forkFrom: sidText });
    const then = prov.forkInput;
    const count = prov.forks;
    if (has(then) && count) {
      await poll();
      const done = await forkInWindow({
        read: async () => (await tmux(['capture-pane', '-p', '-J', '-S', '-500', '-t', id])) ?? '',
        count,
        ready: (screen) => prov.parseScreen(screen).state === 'idle',
        deliver: async () => {
          await deliver(id, then, null);
        },
        close: async () => {
          failPending(id, `${prov.name} did not fork`);
          await tmux(['kill-window', '-t', id]);
          pollSoon(100);
        },
        sleep,
        now: Date.now,
      });
      if (!done)
        throw new Error(
          `${prov.name} did not confirm the fork in time; the new window was closed so it cannot write into the original conversation`,
        );
    }
    if (point) await tmux(['set-option', '-w', '-t', id, FORK_MARK, ForkParents.mark(point)]);
    return { id };
  }
  if (!Agents.provider(cli).can.migrate) {
    requireAgent(cli);
    trustHere();
    if (sidText) {
      await poll();
      const open = snapshot.sessions.find((x) => x.sid === sidText && x.agent === cli && x.running);
      if (open) return { id: open.id, already: true };
      await scanElsewhere();
      const out = elsewhere.get(sidText);
      if (out?.agent === cli) {
        if (!(await Procs.stopProcess(out.pid)))
          throw new Error(
            `The other ${agentLabel(cli)} (pid ${String(out.pid)}) did not stop; close it there and try again`,
          );
        elsewhere.delete(sidText);
      }
      const stopped = snapshot.sessions.find((x) => x.sid === sidText && x.agent === cli);
      if (stopped) {
        await tmux(['send-keys', '-t', stopped.id, 'C-l']);
        const blocked = await startAgent(stopped.id, sidText, cli);
        if (blocked) throw new Error(blocked);
        return { id: stopped.id };
      }
    }
    const id = await createWindow({ name: label, folder, sid: sidText, run: true, agent: cli });
    return { id };
  }
  if (sidText) await scanElsewhere();
  const plan = sidText ? migrationPlan(elsewhere.get(sidText)) : { kind: 'none' as const };
  if (plan.kind === 'stop') {
    if (!(await Procs.stopProcess(plan.pid)))
      throw new Error(`The other Claude (pid ${String(plan.pid)}) did not stop; close it there and try again`);
  }
  if (plan.kind === 'attach') {
    const id = await createWindow({
      name: label,
      folder,
      sid: sidText,
      run: false,
      mcp: mcp === 'brain' ? 'brain' : '',
    });
    await migrateHere(id, sidText);
    return { id };
  }
  const id = await createWindow({ name: label, folder, sid: sidText, run: true, mcp: mcp === 'brain' ? 'brain' : '' });
  return { id };
}
const phoneNotices = new PhonePush.PushNotices();
const phonePush = new PhonePush.PushSender({
  store: {
    read: () => PhonePush.readTokens(INST.home),
    save: (list) => {
      PhonePush.saveTokens(INST.home, list);
    },
    stamp: () => PhonePush.pairingStamp(INST.home),
  },
  send: (msg) => relayClient.push(msg),
  log: (line) => {
    console.log(line);
  },
});
function pushToPhones(sessions: Session[]): void {
  phonePush.offer(phoneNotices.next(sessions, Date.now(), thisComputer()), Date.now()).catch((e: unknown) => {
    console.log(`push to phones failed: ${errMsg(e)}`);
  });
}
type Action = (body: Body) => unknown;
const actions: Record<string, Action> = {
  pushRegister({ token, env }) {
    try {
      phonePush.register(token, env, Date.now());
    } catch (e) {
      throw fail(errMsg(e), errMsg(e) === 'Not paired' ? 409 : 400);
    }
    return { relay: relayClient.status.state };
  },
  pushUnregister({ token }) {
    try {
      phonePush.unregister(token);
    } catch (e) {
      throw fail(errMsg(e), 400);
    }
    return {};
  },
  pairPhone() {
    const s = setupState();
    if (Setup.phonePaired(s)) Setup.save(INST.home, s);
    return pairView();
  },
  pairRelayOff() {
    RelayConfig.turnOff(INST.home);
    return pairView();
  },
  pairRelayOn() {
    if (!RelayConfig.turnOn(INST.home))
      throw fail('No relay to use: this Thoth has no default relay (CC_PANEL_RELAY_DEFAULT is empty).');
    return pairView();
  },
  pairPhoneOff() {
    Pairing.turnOff(INST.home);
    syncRemote();
    return { on: Remote.enabled(INST.home) };
  },
  async pairPhoneStatus() {
    return {
      on: Remote.enabled(INST.home),
      phoneSeen: remote.phoneSeen,
      relayInfo: relayView(),
      firewall: Pairing.firewallView(await Firewall.blocksNode(), Pairing.ways(INST.home)),
    };
  },
  pairPhoneReload() {
    const r = syncRemote();
    return { on: Remote.enabled(INST.home), changed: r.changed, closed: r.closed };
  },
  setupDevices: setupChange((s, b) => {
    Setup.setDevices(s, b['devices']);
  }),
  setupStep: setupChange((s, b) => {
    Setup.setStep(s, b['step']);
  }),
  setupBrain: setupChange((s, b) => {
    const stays = Setup.cloudStays(AGENT_DEVICE_FILE);
    if (stays !== null) throw new Error(stays);
    Setup.setBrain(s, asText(b['device']));
    Setup.forgetCloud(INST.home);
    syncDeviceListener();
    ensureBrainEvents();
  }),
  async speechSet({ url, token }) {
    const s = await speechStore.set(url, token);
    return { url: s.url };
  },
  async speechClear() {
    await speechStore.clear();
    return { url: '' };
  },
  settingsAction({ id }) {
    const a = orderAction(asText(id));
    if (!a) throw new Error('Unknown setting');
    return { order: writeOrder(AGENT_ORDER_FILE, moved(readOrder(AGENT_ORDER_FILE), a.agent, a.dir)) };
  },
  async leaveBrain() {
    const id = deviceIdentity();
    const which = cloudIdentity()?.which;
    if (!id || which === undefined) throw fail('This computer is not in a cloud brain');
    const host = new URL(id.hub).host;
    const agentHub = asText((Devices.readJson(AGENT_DEVICE_FILE) as Devices.DeviceConf | null)?.hub);
    const agent = Leave.agentOnLeave(which, agentHub, id.hub, AGENT_DEVICE_FILE);
    if (agent.refuse !== '') throw fail(agent.refuse, 409);
    const told = await Leave.tellBrain(
      {
        list: async () => {
          const r = await brainRequest('GET', '/api/devices', null, { timeout: Leave.LEAVE_TIMEOUT_MS });
          return { status: r.status, json: r.json };
        },
        revoke: async (did) =>
          (
            await brainRequest(
              'POST',
              `/api/devices/${encodeURIComponent(did)}/revoke`,
              {},
              {
                timeout: Leave.LEAVE_TIMEOUT_MS,
              },
            )
          ).status,
      },
      id.device,
    );
    leaveLocally(host, 'left', agent.removeAgent);
    return { ok: true, told, note: Leave.leaveNote(told, id.device, host) };
  },
  async setupCloudConnect({ link }) {
    const p = Setup.joinLink(link, leftHub());
    const r = await checkCloudLink(p ? `ccbrain://${p.host}/#code=${p.code}` : link);
    if ('fail' in r) throw fail(r.fail.error ?? '', 400, r.fail);
    const s = setupState();
    let joined: ConnectProblem | null;
    try {
      joined = await FirstDevice.joinWithLink(joinWorld(), r.ok, cloudDevice(), joinMe(s));
    } catch (e) {
      joined = Devices.connectError(Devices.errorKind(errCode(e)), r.ok.host);
    }
    if (joined) throw fail(joined.error ?? '', 400, joined);
    joinedCloud(r.ok.host);
    return setupView();
  },
  async setupJoin({ text }) {
    return await SetupJoin.join(text, joinDeps());
  },
  async setupJoinCheck() {
    return await SetupJoin.check(joinDeps());
  },
  async setupJoinCancel() {
    return await SetupJoin.cancel({
      waiting: () => waitingJoin() !== null,
      joinedHub: () => joinDeps().joinedHub(),
      alone: (job) => asker.alone(job),
      withdraw: async () => {
        const hub = waitingJoin()?.hub ?? '';
        const r = await ThothSetup.agentRunner(ROOT, INST.home)(['withdraw'], {});
        return SetupJoin.withdrawNotice(r.code, hub);
      },
      clear: (notice) => {
        fs.rmSync(ThothSetup.deviceFile(INST.home), { force: true });
        joinNotice = notice;
      },
      view: () => setupView(),
    });
  },
  async setupCreateBrain({ address }) {
    const joined = cloudDevice();
    if (joined) throw fail(`This computer has already joined the cloud brain at ${joined.hub ?? ''}.`);
    const v = CreateBrain.start(INST.home, address);
    if ('error' in v) throw fail(v.error);
    createLast = null;
    return setupView();
  },
  async setupCreateBrainCheck({ auto }) {
    if (auto !== true || CreateBrain.autoCheck(createLast)) await checkCreate();
    return setupView();
  },
  async setupCreateBrainCancel() {
    CreateBrain.cancel(INST.home);
    createLast = null;
    return setupView();
  },
  async setupRecoveryMake({ replace }) {
    const hub = cloudDevice()?.hub;
    if (hub === undefined) throw fail('This computer has not joined a cloud brain');
    await recovery.make(hub, recoveryBrain, { replace: replace === true }).catch((e: unknown) => {
      throw fail(errMsg(e));
    });
    return setupView();
  },
  setupRecoveryKey() {
    const hub = cloudDevice()?.hub;
    return { key: hub === undefined ? '' : recovery.key(hub), id: hub === undefined ? '' : recovery.id(hub) };
  },
  setupRecoveryCancel() {
    const hub = cloudDevice()?.hub;
    if (hub !== undefined) recovery.cancel(hub);
    return setupView();
  },
  async setupRecoverySaved() {
    const hub = cloudDevice()?.hub;
    if (hub === undefined) throw fail('This computer has not joined a cloud brain');
    await recovery.saved(hub, recoveryBrain).catch((e: unknown) => {
      throw fail(errMsg(e));
    });
    return setupView();
  },
  async setupCloudDevice({ id: idIn, decision: decisionIn, digits }) {
    const id = asText(idIn);
    const decision = asText(decisionIn);
    if (!id || id.length > 100) throw new Error('No device given');
    const target = deviceTarget();
    if (!target) throw new Error('This computer has not joined a cloud brain');
    const s = setupState();
    if (decision === 'later') {
      s['cloudLater'] = { ...cloudLater(s), [id]: Date.now() + Devices.LATER_MS };
    } else if (['approve', 'ignore', 'unignore', 'revoke'].includes(decision)) {
      const body = decision === 'approve' ? { digits: asText(digits).replaceAll(' ', '') } : {};
      const r = await brainRequest('POST', `/api/devices/${encodeURIComponent(id)}/${decision}`, body, { target });
      if (r.status !== 200)
        throw new Error(`The cloud brain did not ${decision} this computer: ${replyError(r, true)}`);
      if (truthy(s['cloudLater']))
        s['cloudLater'] = Object.fromEntries(Object.entries(cloudLater(s)).filter(([k]) => k !== id));
    } else throw new Error('Choose Approve, Ignore, Later, Unignore or Disconnect');
    Setup.save(INST.home, s);
    joinsGen.bump();
    if (decision === 'later') showPushedJoins();
    return setupView(s);
  },
  setupCloudCode({ name }) {
    return setupCloudCode(name);
  },
  setupKeepOn: setupChange((s, b) => {
    Setup.ackKeepOn(s, b['ack']);
  }),
  setupFinish: setupChange((s) => {
    Setup.finish(s);
  }),
  setupPair({ device }) {
    const s = setupState();
    if (s.brain === Setup.CLOUD)
      throw fail('Your brain is in the cloud: your other computers join it with the cloud join command');
    let p: ReturnType<typeof Devices.startPair>;
    try {
      p = Devices.startPair(s, asText(device));
    } catch (e) {
      throw fail(errMsg(e));
    }
    Setup.save(INST.home, s);
    syncDeviceListener();
    const addresses = hubAddresses();
    const first = addresses[0];
    if (first === undefined)
      throw fail('This computer has no local network or Tailscale address, so other devices cannot reach it');
    return { ...p, addresses, commands: Devices.commands(first, p.code, p.device) };
  },
  setupRevoke: setupChange((s, b) => {
    Devices.revoke(s, asText(b['device']));
  }),
  async deviceAdd({ name: nameIn, os: osIn }) {
    const name = asText(nameIn).trim().toLowerCase();
    const dos = asText(osIn).trim().toLowerCase();
    try {
      Devices.checkNewDevice(name, dos);
    } catch (e) {
      throw fail(errMsg(e));
    }
    const pick = (c: { windows: string; posix: string }): string => (dos === 'windows' ? c.windows : c.posix);
    if (deviceIdentity()) {
      let r: Awaited<ReturnType<typeof setupCloudCode>>;
      try {
        r = await setupCloudCode(name);
      } catch (e) {
        throw fail(errMsg(e));
      }
      return {
        mode: 'cloud',
        device: r.device,
        os: dos,
        code: r.code,
        expires: r.expires,
        command: pick(r.commands),
        prompt: SetupPrompt.panelPrompt(r),
        firewall: null,
      };
    }
    const addresses = hubAddresses();
    const first = addresses[0];
    if (first === undefined)
      throw fail(
        'This computer has no local network or Tailscale address, so other computers cannot reach it. Connect it to your network, then try again',
      );
    let taken: string[] = [];
    try {
      const list = deviceArray(await brainCall('GET', '/api/devices'));
      if (list) taken = list.map((d) => d.name);
    } catch {}
    const s = setupState();
    let p: ReturnType<typeof Devices.addDevice>;
    try {
      p = Devices.addDevice(s, name, dos, taken);
    } catch (e) {
      throw fail(errMsg(e));
    }
    Setup.save(INST.home, s);
    syncDeviceListener();
    const fw = Setup.checks({ otherDevices: true }).find((c) => c.id === 'firewall' && !c.ok);
    return {
      mode: 'local',
      device: p.device,
      os: dos,
      code: p.code,
      expires: p.expires,
      command: pick(Devices.commands(first, p.code, p.device)),
      firewall: fw ? { cause: fw.cause, fix: fw.fix } : null,
    };
  },
  deviceCancelCode({ name: nameIn }) {
    if (deviceIdentity()) throw fail('Your brain is in the cloud: remove the computer from All Devices');
    const s = setupState();
    const out = LocalAuth.cancelCode(s.devices, asText(nameIn).trim());
    if (typeof out === 'string') throw fail(out, 409);
    s.devices = out;
    Setup.save(INST.home, s);
    syncDeviceListener();
    return { ok: true };
  },
  async deviceStatus({ name: nameIn }) {
    const name = asText(nameIn);
    if (deviceIdentity()) {
      const list = await brainCall('GET', '/api/devices').catch(() => []);
      const d = (deviceArray(list) ?? []).find(
        (x) => x.name === name && ((x.status ?? '') || 'approved') === 'approved',
      );
      return {
        joined: !!d,
        sessions: d ? Number(d.sessions ?? 0) : 0,
        pushed: d !== undefined && (truthy(d.last_seen) || truthy(d.last_sync)),
      };
    }
    const d = setupState().devices.find((x) => x.name === name && x.self !== true);
    return {
      joined: d?.connected === true,
      sessions: d ? Number(d['sessions'] ?? 0) : 0,
      pushed: truthy(d?.['lastSeen']),
      lastSeen: d ? Number(d['lastSeen'] ?? 0) : 0,
      waiting: !!(d?.pair && d.pair.expires > Date.now()),
    };
  },
  deviceReconnect({ name: nameIn }) {
    const name = asText(nameIn).trim();
    if (deviceIdentity())
      throw fail(
        'Your brain is in the cloud. Its address does not change; check that the other computer is on and online',
      );
    const addresses = hubAddresses();
    const first = addresses[0];
    if (first === undefined)
      throw fail(
        'This computer has no local network or Tailscale address, so other computers cannot reach it. Connect it to your network, then try again',
      );
    const s = setupState();
    let p: ReturnType<typeof Devices.reconnect>;
    try {
      p = Devices.reconnect(s, name);
    } catch (e) {
      throw fail(errMsg(e));
    }
    const dos = s.devices.find((d) => d.name === name)?.os;
    Setup.save(INST.home, s);
    syncDeviceListener();
    const c = Devices.commands(first, p.code, p.device);
    const fw = Setup.checks({ otherDevices: true }).find((x) => x.id === 'firewall' && !x.ok);
    return {
      mode: 'local',
      device: p.device,
      os: dos,
      code: p.code,
      expires: p.expires,
      since: Date.now(),
      command: dos === 'windows' ? c.windows : c.posix,
      firewall: fw ? { cause: fw.cause, fix: fw.fix } : null,
    };
  },
  async deviceRemove({ name: nameIn, keep: keepIn }) {
    const name = asText(nameIn).trim();
    if (!name || name.length > 100) throw fail('No computer given');
    const s = setupState();
    const me = cloudDevice();
    if (
      s.devices.some((d) => d.self === true && d.name === name) ||
      (me !== null && confDevice(me) === name) ||
      name === LOCAL_DEVICE
    )
      throw fail('This computer cannot be removed from its own panel');
    const cloud = deviceIdentity() !== null;
    if (INST.test && !cloud && !env('CC_BRAIN_PORT'))
      throw fail('A test instance cannot remove a computer from your real brain');
    if (keepIn === true) return removeKeepingData(s, name, cloud);
    const before = JSON.stringify(s.devices);
    let listed: ReturnType<typeof Devices.removeDevice>;
    try {
      listed = Devices.removeDevice(s, name);
    } catch (e) {
      throw fail(errMsg(e));
    }
    const keep = (): void => {
      if (JSON.stringify(s.devices) !== before) {
        Setup.save(INST.home, s);
        syncDeviceListener();
      }
    };
    let r: BrainReply;
    try {
      r = await brainRequest('POST', '/api/devices/remove', { name });
    } catch {
      throw fail(
        cloud
          ? 'Your cloud brain does not answer, so nothing was removed. Try again when it is up'
          : 'The brain is not answering on this computer, so nothing was removed. Start it, then try again',
        502,
      );
    }
    const msg = replyError(r, true);
    if (r.status === 200) {
      keep();
      updateJobs.forget(name);
      const rj = asObj(r.json);
      return {
        ok: true,
        device: name,
        sessions: Number(rj?.['sessions'] ?? 0),
        memories: Number(rj?.['memories'] ?? 0),
      };
    }
    if (r.status === 404 && /no device called/.test(msg)) {
      if (!listed) throw fail(`There is no computer called "${name}"`, 404);
      keep();
      return { ok: true, device: name, sessions: 0, memories: 0 };
    }
    if (r.status === 404) {
      if (cloud) {
        const list = await brainCall('GET', '/api/devices').catch(() => []);
        const d = (deviceArray(list) ?? []).find((x) => x.name === name && has(x.id));
        if (d && has(d.id)) await brainRequest('POST', `/api/devices/${encodeURIComponent(d.id)}/revoke`, {});
        keep();
        return {
          ok: true,
          device: name,
          partial: true,
          note: `"${name}" is disconnected, but your cloud brain is an older version and kept its sessions. Update the brain on the server, then remove "${name}" again.`,
        };
      }
      throw fail(
        'The brain on this computer is an older version and cannot remove a computer. Restart the brain, then try again',
        409,
      );
    }
    throw fail(`The brain did not remove "${name}": ${msg}`, r.status === 409 ? 400 : 502);
  },
  async setupFix({ id }) {
    const r = await SetupFix.runFix(asText(id), { app: Permissions.lastApp() });
    Firewall.forget();
    return r;
  },
  async setupMoveIn({ sid }) {
    if (!isSid(sid)) throw new Error('Bad session id');
    await scanElsewhere();
    const args = SetupOutside.moveInArgs(elsewhere.get(sid), isDir);
    const { id } = await newSession(args);
    return { id, sid, name: args.name };
  },
  upload({ name, data }) {
    const { path: file } = Attachments.saveUpload(ATTACH_DIR, { name, data } as Attachments.Upload);
    return { path: file };
  },
  attachmentsExist({ paths }) {
    return { paths: Attachments.existingAttachments(paths, ATTACH_DIR) };
  },
  async highlight({ code, lang }) {
    if (typeof code !== 'string' || code.length > 200000) throw new Error('Bad code');
    return { html: await highlight(code, asText(lang)) };
  },
  async adopt({ sid: sidIn, folder, pid, name, agent: agentIn, byPid }) {
    let sid = sidIn === '' ? '' : isSid(sidIn) ? sidIn : null;
    if (sid === null) throw new Error('Bad session id');
    if (!Agents.validChoice(agentIn)) throw new Error('Unknown agent');
    const agent = agentOf(agentIn);
    const prov = Agents.provider(agent);
    const outside = Number(pid);
    if (!Number.isInteger(outside) || outside <= 1) throw new Error('Bad pid');
    sid = await adoptSid({
      sid,
      byPid: byPid === true,
      agent,
      name: prov.name,
      pid: outside,
      holders: async () => (await scanPanes({ adopt: true })).found,
    });
    if (sid !== '' && !Agents.validSid(prov, sid)) throw new Error('Bad session id');
    if (sid === '') requireAgent(agent);
    else if (!prov.can.migrate) {
      requireAgent(agent);
      if (!Agents.hasConversation(prov, sid, asText(folder)))
        throw new Error(`No ${prov.name} conversation ${sid} in ${prov.recordsDir}`);
    }
    if (typeof folder !== 'string' || !folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory())
      throw new Error('Folder not found');
    await poll();
    const s = sid === '' ? undefined : snapshot.sessions.find((x) => x.sid === sid);
    if (s?.running === true) return { id: s.id, already: true };
    let id = s?.id;
    if (!has(id)) {
      const info = sid === '' ? null : prov.info(sid, folder);
      const label = (asText(name) || (info ? info.title : '') || path.basename(folder)).slice(0, 30);
      id = await createWindow({ name: label, folder, sid, run: false, agent });
    }
    adoptions.set(id, { sid, pid: outside, until: Date.now() + 120000, agent });
    watchAdoptions();
    return { id };
  },
  testScope({ ids, ttlSec }) {
    if (!Array.isArray(ids) || !ids.length) {
      testScope = null;
      return { scope: null };
    }
    testScope = {
      ids: new Set(ids.map((x) => asText(x))),
      until: Date.now() + Math.min(Number(ttlSec) || 600, 1800) * 1000,
    };
    return { scope: [...testScope.ids], until: testScope.until };
  },
  route(args) {
    const { text: textIn, dry, attachments, folder, agent } = args;
    const text = withAttachments(textOrNull(textIn), attachments);
    if (!text) throw new Error('Empty request');
    const prefs: NewSessionPrefs = { ownApp: ownAppArgs.has(args) };
    if (folder !== undefined && folder !== null && folder !== '') {
      if (typeof folder !== 'string' || !isDir(folder)) throw new Error('Folder not found');
      prefs.folder = folder;
    }
    if (agent !== undefined && agent !== null && agent !== '') {
      if (!Agents.isAgent(agent)) throw new Error('Unknown agent');
      requireAgent(agent);
      prefs.agent = agent;
    }
    return { routeId: route(text, truthy(dry), prefs) };
  },
  async routeTo({ routeId, target, folder: folderIn, name, agent }) {
    const r = routes.find((x) => x.id === routeId);
    if (!r) throw new Error('Request not found');
    let id = asText(target);
    if (!id) {
      const folder = asText(folderIn) || defaultFolder();
      if (!fs.existsSync(folder)) throw new Error('Folder not found');
      requireAgent(agent);
      id = await createWindow({
        name: taskName(asText(name) || r.newName, r.text),
        folder,
        sid: '',
        run: true,
        agent: asText(agent),
      });
      await poll();
    }
    const ts = snapshot.sessions.find((x) => x.id === id);
    setRoute(r.id, { decided: 'manual', reason: `You chose ${ts ? ts.name : 'a new session'}.`, choices: [] });
    await deliver(id, r.task ?? r.text, r.id);
    return { id };
  },
  async command({ text: textIn, target, folder: folderIn, attachments, agent: agentIn }) {
    const text = withAttachments(textOrNull(textIn), attachments);
    const keys = Commands.typed(text);
    const cmd = Commands.parse(text);
    if (keys === null || cmd === null) throw new Error('Not a command. A command starts with /name');
    await poll();
    let id = asText(target);
    let name = 'a new session';
    let folder = '';
    if (id) {
      const s = snapshot.sessions.find((x) => x.id === id);
      if (!s) throw new Error('No such session');
      if (!Agents.provider(s.agent).can.commands)
        throw new Error(`Slash commands do not run in a ${agentLabel(s.agent)} session`);
      name = s.name;
    } else {
      folder = asText(folderIn) || defaultFolder();
      if (!isDir(folder)) throw new Error('Folder not found');
      const agent = Commands.commandAgent(asText(agentIn), Agents.providers());
      id = await createWindow({ name: taskName('', `/${cmd.name}`), folder, sid: '', run: true, agent });
      await poll();
    }
    const rid = nextRouteId();
    routes.unshift({ id: rid, ts: Date.now(), text: text.trim(), status: 'routing', command: true });
    setRoute(rid, { decided: 'manual', reason: `You chose ${name}.`, ...(folder ? { folder } : {}) });
    await deliver(id, keys, rid);
    return { routeId: rid, id };
  },
  async queue({ id, text: textIn, attachments }) {
    const text = withAttachments(textOrNull(textIn), attachments, { onlyIn: ATTACH_DIR });
    if (!text) throw new Error('Empty message');
    await poll();
    const files = Attachments.attachmentPaths(attachments, { onlyIn: ATTACH_DIR });
    const qid = await deliver(asText(id), text, null, { sent: asText(textIn), files });
    return { qid };
  },
  sendNow({ id: idIn, qid }) {
    const id = asText(idIn);
    const q = Queue.sendNow(pending.get(id) ?? [], asText(qid), typingInto.has(id));
    setRoute(q.routeId, { status: 'sending' });
    void flushPending();
    return {};
  },
  unqueue({ id: idIn, qid }) {
    const id = asText(idIn);
    const queue = pending.get(id) ?? [];
    const q = Queue.unqueue(queue, asText(qid), typingInto.has(id));
    if (!queue.length) pending.delete(id);
    if (q.routeId !== null) {
      routes = routes.filter((x) => x.id !== q.routeId);
      saveRoutes();
      snapshot.routes = routes.slice(0, 30);
      broadcast();
    }
    return { text: q.sent ?? q.text, attachments: q.files ?? [] };
  },
  dismissRoute({ routeId }) {
    routes = routes.filter((x) => x.id !== routeId);
    saveRoutes();
    snapshot.routes = routes.slice(0, 30);
    broadcast();
    return {};
  },
  async new(body) {
    const device = asText(body['device']);
    if (device && device !== LOCAL_DEVICE)
      throw new Error('A session on another computer can be started only from this Mac’s own Thoth');
    const { result } = await LocalNew.startLocalNew(body, {
      ownApp: ownAppArgs.has(body),
      start: newSession,
      poll,
      deliver: (id, text) => deliver(id, text, null),
      log: console.log,
    });
    return result;
  },
  async start({ id }) {
    const s = await findSession(id);
    if (!s) throw new Error('No such session');
    if (s.running) return {};
    if (s.state === 'elsewhere' && (await migrateHere(s.id, s.sid))) return {};
    await tmux(['send-keys', '-t', s.id, 'C-l']);
    const blocked = await startAgent(s.id, isSid(s.sid) ? s.sid : '', s.agent);
    if (blocked) throw new Error(blocked);
    return {};
  },
  async interrupt({ id }) {
    await tmux(['send-keys', '-t', asText(id), 'Escape']);
    return {};
  },
  async permissionMode({ id, mode }) {
    const s = await findSession(id);
    if (!s) throw new Error('No such session');
    const refused = ModeKeys.refuseSwitch(s.options.length > 0 ? 'needs' : s.state, s.agent === 'claude');
    if (refused !== null) throw new Error(refused);
    const read = async (): Promise<string> => (await tmux(['capture-pane', '-p', '-J', '-t', s.id])) ?? '';
    if (mode === undefined || mode === null || mode === '') {
      const screen = await read();
      return { mode: ModeKeys.modeOfScreen(screen), effort: ModeKeys.effortOfScreen(screen) };
    }
    if (!ModeKeys.isPickableMode(mode)) throw new Error('Unknown permission mode');
    const reached = await ModeKeys.switchMode(mode, {
      read,
      press: async () => {
        await tmux(['send-keys', '-t', s.id, ModeKeys.CYCLE_KEY]);
      },
      wait: sleep,
    });
    if (reached !== mode) throw new Error(`Claude Code did not switch to ${mode}; it shows ${reached ?? 'no mode'}`);
    return { mode: reached, effort: ModeKeys.effortOfScreen(await read()) };
  },
  async choose({ id, n }) {
    const s = await findSession(id);
    if (!s || !s.options.length) throw new Error('No choice is waiting');
    const target = Number(n);
    if (!s.options.some((o) => o.n === target)) throw new Error('Bad option');
    if (Choose.tooSoonAfterEnter(lastEnterAt.get(s.id), Date.now()))
      throw new Error('A choice was just sent to this session. Look at its menu again, then choose.');
    const { parse } = screenOf(s.agent);
    const keys = Agents.provider(s.agent).menuKeys;
    const readMenu = async (): Promise<Choose.MenuRead | null> => {
      const p = parse((await tmux(['capture-pane', '-p', keys?.styled === true ? '-e' : '-J', '-t', s.id])) ?? '');
      return p.options.length ? { selected: p.selected ?? -1, menu: menuKey(p), ns: p.options.map((o) => o.n) } : null;
    };
    const first = await readMenu();
    if (!first) throw new Error('No choice is waiting');
    const seen = menuSince.get(s.id);
    const guard = Agents.provider(s.agent).input.menuGuardMs;
    const enterAt = guard > 0 ? (seen?.key === first.menu ? seen.at : Date.now()) + guard : 0;
    if (Choose.tooSoonAfterEnter(lastEnterAt.get(s.id), Date.now()))
      throw new Error('A choice was just sent to this session. Look at its menu again, then choose.');
    choosing.get(s.id)?.cancel();
    const startedAt = Date.now();
    const lastArrow = lastArrowAt.get(s.id) ?? -Infinity;
    const recentArrow = Date.now() - lastArrow < 2000 ? lastArrow : -Infinity;
    const job = Choose.start(
      {
        read: readMenu,
        send: async (key, count, alive) => {
          for (let i = 0; i < count && alive(); i++) {
            if (i > 0) await sleep(40);
            if (!alive()) break;
            const mark = key === 'Enter' ? lastEnterAt : lastArrowAt;
            mark.set(s.id, Date.now());
            await tmux(['send-keys', '-t', s.id, Choose.keyFor(key, keys)]);
            mark.set(s.id, Date.now());
          }
        },
        now: () => Date.now(),
        later: (fn, ms) => {
          setTimeout(() => void fn(), ms);
        },
        enterTaken: () => (lastEnterAt.get(s.id) ?? -Infinity) >= startedAt,
      },
      Choose.newJob(target, first, Date.now(), enterAt, recentArrow),
      (r) => {
        if (choosing.get(s.id) === job) choosing.delete(s.id);
        if (r.chosen) {
          menuSince.delete(s.id);
          pollSoon(300);
        } else if (r.why !== 'cancelled') console.log(`choose ${s.id} option ${String(target)}: ${r.why}`);
      },
    );
    choosing.set(s.id, job);
    await job.first;
    return {};
  },
  async toggle({ id, n }) {
    const s = await findSession(id);
    if (!s) throw new Error('No such session');
    const key = AskMulti.toggleKey(
      screenOf(s.agent).parse((await tmux(['capture-pane', '-p', '-J', '-t', s.id])) ?? ''),
      Number(n),
    );
    await tmux(['send-keys', '-t', s.id, key]);
    pollSoon(300);
    return {};
  },
  async submitAnswers({ id }) {
    const s = await findSession(id);
    if (!s) throw new Error('No such session');
    await AskMulti.submitAnswers({
      read: async () => (await tmux(['capture-pane', '-p', '-J', '-t', s.id])) ?? '',
      send: async (key) => {
        if (key === 'Enter') lastEnterAt.set(s.id, Date.now());
        await tmux(['send-keys', '-t', s.id, key]);
      },
      now: () => Date.now(),
      sleep,
    });
    pollSoon(300);
    return {};
  },
  async send({ id: idIn, text, attachments }) {
    const id = asText(idIn);
    const full = withAttachments(textOrNull(text), attachments);
    if (!full) throw new Error('Empty message');
    const shown =
      asText(text).trim() ||
      (Array.isArray(attachments) ? attachments : []).map((p) => path.basename(asText(p))).join(' ');
    const target = snapshot.sessions.find((x) => x.id === id);
    const mode = HookState.sendMode(startGate, id, target?.state ?? '');
    if (mode === 'queue') {
      const files = (Array.isArray(attachments) ? attachments : []).map((p) => asText(p));
      const qid = await deliver(id, full, null, { sent: asText(text), files });
      return { queued: true, qid };
    }
    if (mode === 'refuse')
      throw new Error('Claude has not started in this window yet (no input box). Try again when it shows Ready.');
    const echo = echoes.add(id, {
      text: shown,
      at: Date.now(),
      sent: asText(text),
      files: (Array.isArray(attachments) ? attachments : []).map((p) => asText(p)),
    });
    if (target && Asks.holdsDraft(target)) await tmux(['send-keys', '-t', id, 'C-u']);
    typingInto.add(id);
    const typed = await echoes
      .typing(id, echo, () => typeText(id, full, agentOf(target?.agent)))
      .finally(() => typingInto.delete(id));
    HookState.checkTyped(typed);
    await afterPaste(id, full, target?.agent);
    await sleep(80);
    await tmux(['send-keys', '-t', id, 'Enter']);
    return {};
  },
  async resend({ id: idIn, echo }) {
    const id = asText(idIn);
    await echoes.resend(id, asText(echo), (text, files) =>
      Promise.resolve(actions['send']?.({ id, text, attachments: files })),
    );
    return {};
  },
  discardEcho({ id, echo }) {
    echoes.discard(asText(id), asText(echo));
    return {};
  },
  async rename({ id: idIn, name }) {
    const id = asText(idIn);
    if (typeof name !== 'string' || !name.trim()) throw new Error('Empty name');
    const n = Array.from(name.trim()).slice(0, 30).join('');
    await tmux(['set-option', '-w', '-t', id, '@label', n]);
    await tmux(['rename-window', '-t', id, n]);
    return {};
  },
  tidyStart({ keep }) {
    const keepIds = Array.isArray(keep) ? keep.map((k) => asText(k)) : [];
    return { id: tidyJobs.start(keepIds) };
  },
  tidyCancel({ id }) {
    return { cancelled: tidyJobs.cancel(asText(id)) };
  },
  async close({ id: idIn }) {
    const id = asText(idIn);
    const request = RemoteNew.requestOfRow(id);
    if (request) {
      newJobs.cancel(request);
      return {};
    }
    const s = await findSession(id);
    if (s?.running === true) {
      await tmux(['send-keys', '-t', id, 'Escape']);
      await sleep(150);
      await tmux(['send-keys', '-t', id, '-l', '--', Agents.provider(s.agent).input.exitCommand]);
      await sleep(600);
      await tmux(['send-keys', '-t', id, 'Enter']);
      for (let i = 0; i < 25; i++) {
        await sleep(200);
        const cmd = ((await tmux(['display-message', '-p', '-t', id, '#{pane_current_command}'])) ?? '').trim();
        if (SHELLS.has(cmd)) break;
      }
    }
    if (Restore.isLastWindow(await tmux(['list-windows', '-t', S, '-F', '#{window_id}']), id)) {
      const home = (
        (await tmux(['new-window', '-d', '-P', '-F', '#{window_id}', '-t', `${S}:`, '-n', 'home', '-c', HOME])) ?? ''
      ).trim();
      if (home !== '') {
        await waitForPrompt(home);
        await fixPaneCwd(home, HOME);
      }
    }
    await tmux(['kill-window', '-t', id]);
    return {};
  },
  async pickFolder() {
    const cmd = Desktop.pickFolderCommand();
    if (cmd === null) return { folder: '' };
    const out = await new Promise<string>((r) => {
      execFile(cmd[0], cmd[1], { encoding: 'utf8', windowsHide: true }, (e, o) => {
        r(e ? '' : o);
      });
    });
    return { folder: Desktop.pickedFolder(out) };
  },
  reveal({ folder, app }) {
    if (typeof folder !== 'string' || !fs.existsSync(folder)) throw new Error('Folder not found');
    if (!snapshot.sessions.some((s) => s.folder === folder) || !fs.statSync(folder).isDirectory())
      throw new Error('Not a folder of a session on this computer');
    Desktop.launch(Desktop.revealCommand(folder, app));
    return {};
  },
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};
const STATIC: Record<string, string> = {
  '/xterm.js': 'node_modules/@xterm/xterm/lib/xterm.js',
  '/xterm.css': 'node_modules/@xterm/xterm/css/xterm.css',
  '/addon-fit.js': 'node_modules/@xterm/addon-fit/lib/addon-fit.js',
  '/addon-web-links.js': 'node_modules/@xterm/addon-web-links/lib/addon-web-links.js',
  '/vendor/marked.js': 'node_modules/marked/lib/marked.umd.js',
  '/vendor/marked-katex.js': 'node_modules/marked-katex-extension/lib/index.umd.js',
  '/vendor/katex.js': 'node_modules/katex/dist/katex.min.js',
  '/vendor/katex.css': 'node_modules/katex/dist/katex.min.css',
  '/vendor/purify.js': 'node_modules/dompurify/dist/purify.min.js',
  '/vendor/mermaid.js': 'node_modules/mermaid/dist/mermaid.min.js',
};
const STATIC_DIRS: Record<string, string> = { '/vendor/fonts/': 'node_modules/katex/dist/fonts/' };
const staticTags = new StaticCache.Tags();

const browserCode = new Map<string, { mtime: number; code: string }>();
function browserScript(tsFile: string): string {
  const mtime = fs.statSync(tsFile).mtimeMs;
  const hit = browserCode.get(tsFile);
  if (hit?.mtime === mtime) return hit.code;
  const code = stripTypeScriptTypes(fs.readFileSync(tsFile, 'utf8'), { mode: 'strip' });
  browserCode.set(tsFile, { mtime, code });
  return code;
}

type Chat = SessionChat;
const transcriptReads = new TranscriptReads(2);
async function sendRead(res: http.ServerResponse, read: Promise<unknown> | null): Promise<void> {
  if (read === null) {
    sendJson(res, 503, { error: 'Busy reading other transcripts; try again' });
    return;
  }
  let v: unknown;
  try {
    v = await read;
  } catch {
    sendJson(res, 500, { error: 'Could not read the transcript' });
    return;
  }
  sendJson(res, 200, v);
}

function transcriptSession(win: string): TranscriptSession | null {
  const s = snapshot.sessions.find((x) => x.id === win);
  return s ? { provider: Agents.provider(s.agent), sid: s.sid, folder: s.folder } : null;
}

function chatFor(win: string): Chat | null {
  const s = snapshot.sessions.find((x) => x.id === win);
  if (!s) return null;
  if (!isSid(s.sid)) return { sid: '', mtime: 0, items: [] };
  return Agents.provider(s.agent).chat(s.sid, s.folder);
}

type PhoneItem = Record<string, unknown> & { id: string };
const chatRevisions = new Map<string, ChatRevisions<PhoneItem>>();
function revisionsFor(sid: string): ChatRevisions<PhoneItem> {
  let r = chatRevisions.get(sid);
  if (r) chatRevisions.delete(sid);
  else r = new ChatRevisions<PhoneItem>();
  chatRevisions.set(sid, r);
  if (chatRevisions.size > 50) {
    const oldest = chatRevisions.keys().next();
    if (oldest.done !== true) chatRevisions.delete(oldest.value);
  }
  return r;
}

type PhoneView = ReturnType<typeof Media.phoneView>;
const phoneViews = new WeakMap<object, PhoneView>();
const olderPages = new PhonePages.OlderPages();
function phoneViewFor(c: Chat): PhoneView {
  let v = phoneViews.get(c.items);
  if (!v) {
    v = Media.phoneView(c.items, { home: os.homedir(), allowDirs: [ATTACH_DIR] });
    phoneViews.set(c.items, v);
  }
  return v;
}
const SAFE_FILE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
};
const SAFE_IMAGE_MIME = /^image\/(png|jpeg|gif|webp|heic|heif)$/;

async function withCopy<T>(fd: number, ext: string, fn: (copy: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccfile-'));
  const copy = path.join(dir, 'f.' + ext);
  try {
    const out = fs.openSync(copy, 'w', 0o600);
    const buf = Buffer.alloc(1 << 20);
    let n: number;
    let pos = 0;
    while ((n = fs.readSync(fd, buf, 0, buf.length, pos)) > 0) {
      fs.writeSync(out, buf, 0, n);
      pos += n;
    }
    fs.closeSync(out);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  try {
    return await fn(copy);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function sendThumb(res: http.ServerResponse, file: string): void {
  res.writeHead(200, {
    'Content-Type': file.endsWith('.jpg') ? 'image/jpeg' : 'image/png',
    'Cache-Control': 'private, max-age=86400',
    ...SAFE_FILE_HEADERS,
  });
  fs.createReadStream(file).pipe(res);
}

function sendJson(res: http.ServerResponse, code: number, obj: unknown): void {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
function sendEmpty(res: http.ServerResponse, code: number): void {
  res.writeHead(code);
  res.end();
}
function errorReply(e: unknown): { error: string; problem?: unknown } {
  const extra = e instanceof Error && 'extra' in e ? e.extra : undefined;
  return { error: errMsg(e), ...(extra !== undefined && extra !== null ? { problem: extra } : {}) };
}
const LOCAL_ADDRESS = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;
const fromThisMac = (req: http.IncomingMessage): boolean => LOCAL_ADDRESS.test(req.socket.remoteAddress ?? '');
const viaRemote = new WeakSet<http.IncomingMessage>();
const phoneRequests = new WeakSet<http.IncomingMessage>();
const speechStore = new Speech.Store(INST.home);
const ownAppArgs = new WeakSet<object>();

const confirms = new LocalAuth.Confirmations();
let authKey = LocalAuth.adopt(INST.home, '', process.platform);
function heldKey(): string {
  authKey = LocalAuth.adopt(INST.home, authKey, process.platform);
  return authKey;
}
const appSockets = new Set<WebSocket>();
const localPages = new Set<WebSocket>();
let helloReady: boolean | null = process.platform === 'win32' ? null : false;
let helloBusy = '';
let helloMisses = 0;
let helloKey = '';
const PAGE_KEY = crypto.randomBytes(16).toString('hex');
if (process.platform === 'win32') {
  const check = (): void => {
    void WinHello.helloSupported().then((ok) => {
      const s = WinHello.checkStep(helloReady, helloMisses, ok);
      helloMisses = s.misses;
      setTimeout(check, s.nextMs).unref();
      if (s.ready === helloReady) return;
      helloReady = s.ready;
      broadcast();
    });
  };
  check();
}
const confirmPrompt = (): string => (process.platform === 'win32' && helloReady === true ? LocalAuth.PROMPT_HELLO : '');
const appOpen = (): boolean => (process.platform === 'win32' ? localPages.size > 0 : appSockets.size > 0);
const deviceNames = new Map<string, string>();
const canConfirmHere = (): boolean => LocalAuth.canConfirm(process.platform, heldKey(), helloReady);
const confirmBlock = (): string => LocalAuth.blockText(process.platform, heldKey(), helloReady);
const askedBy = (req: http.IncomingMessage): LocalAuth.Pending['from'] =>
  req.headers['x-thoth-client'] === 'app' ? 'app' : 'api';
function whoOf(name: string, args: Record<string, unknown>): string {
  if (name !== 'setupCloudDevice') return '';
  const id = asText(args['id']);
  return joins.find((j) => j.id === id)?.name ?? deviceNames.get(id) ?? '';
}
function holdGuarded(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  name: string,
  args: Record<string, unknown>,
): boolean {
  const g = guardFor(name, args);
  if (!g) return false;
  const r = LocalAuth.hold(confirms, name, args, g, {
    block: confirmBlock(),
    appOpen: appOpen(),
    from: askedBy(req),
    now: Date.now(),
    prompt: confirmPrompt(),
  });
  if (!r) return false;
  if (r.held) {
    broadcast();
    setTimeout(broadcast, LocalAuth.PENDING_MS + 1000).unref();
  }
  sendJson(res, r.status, r.json);
  return true;
}
function guardFor(name: string, args: Record<string, unknown>): LocalAuth.Guard | null {
  if (name === 'setupDevices') return LocalAuth.devicesGuard(setupState().devices, args['devices']);
  if (name === 'setupCloudConnect') {
    const p = Setup.joinLink(args['link'], leftHub());
    return LocalAuth.guardOf(name, p ? { link: `ccbrain://${p.host}/#code=${p.code}` } : args);
  }
  if (name === 'setupJoin') return SetupJoin.guard(args['text'], leftHub());
  if (name === 'leaveBrain') return { label: `leave the cloud brain at “${cloudDevice()?.hub ?? ''}”` };
  if (name === 'setupBrain' && cloudDevice())
    return { label: `disconnect this computer from the cloud brain at “${cloudDevice()?.hub ?? ''}”` };
  return LocalAuth.guardOf(name, args, whoOf(name, args));
}
async function localAuthCall(name: string, args: Record<string, unknown>): Promise<LocalAuth.Reply> {
  const now = Date.now();
  const id = asText(args['id']);
  if (name === 'localAuthStatus') return { status: 200, json: confirms.status(id, asText(args['token']), now) };
  if (name === 'localAuthCancel') {
    const ok = confirms.cancel(id, now);
    if (ok) broadcast();
    return { status: 200, json: { ok } };
  }
  if (name === 'localAuthPrompt') return await helloPrompt(id, asText(args['token']), asText(args['pageKey']));
  const refused = LocalAuth.signedConfirmBlock(process.platform);
  if (refused) return { status: 403, json: { error: refused } };
  return await confirmSigned(id, heldKey(), asText(args['signature']), now);
}
async function confirmSigned(id: string, key: string, signature: string, now: number): Promise<LocalAuth.Reply> {
  const run = async (p: LocalAuth.Pending): Promise<unknown> => {
    const action = Object.hasOwn(actions, p.name) ? actions[p.name] : undefined;
    if (!action) throw fail('Unknown action');
    if (p.name === 'setupDevices' && guardFor(p.name, p.args)?.label !== p.label)
      throw fail('The list of computers changed since you confirmed. Try again', 409);
    broadcast();
    return await action(p.args);
  };
  try {
    return await LocalAuth.confirm(confirms, key, id, signature, run, now);
  } finally {
    pollSoon(200);
    broadcast();
  }
}
async function helloPrompt(id: string, token: string, pageKey: string): Promise<LocalAuth.Reply> {
  return await WinHello.helloPrompt(id, token, {
    block:
      confirmPrompt() === LocalAuth.PROMPT_HELLO
        ? ''
        : LocalAuth.blockText(process.platform, heldKey(), helloReady) || 'Only on Windows',
    fromPage: pageKey.length === PAGE_KEY.length && crypto.timingSafeEqual(Buffer.from(pageKey), Buffer.from(PAGE_KEY)),
    held: () => helloKey,
    pin: (k) => {
      helloKey ||= k;
    },
    now: Date.now,
    waiting: (x) => confirms.get(x, Date.now()),
    busy: () => helloBusy,
    setBusy: (x) => {
      helloBusy = x;
      broadcast();
    },
    sign: (p) =>
      WinHello.helloSign({
        account: WinHello.helloAccount(INST.home),
        message: LocalAuth.signedText(p.id, p.name),
        label: p.label,
        timeoutMs: p.expires - Date.now(),
      }),
    cancel: (x) => {
      confirms.cancel(x, Date.now());
    },
    confirm: (x, key, signature) => confirmSigned(x, key, signature, Date.now()),
  });
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  Perf.traceRequest(req, res, { stats: perfStats, log: perfLog }, viaRemote.has(req) ? 'remote' : 'local');
  const served = serveRequest(req, res).catch((error: unknown) => {
    console.log(
      `request failed: ${req.method ?? ''} ${Perf.endpointName(req.method ?? 'GET', requestPath(req))}: ${errMsg(error)}`,
    );
    answerFailure(res, 500);
  });
  Perf.unmark();
  await served;
}
const requestPath = (req: http.IncomingMessage): string => requestUrl(req.url, 'http://x')?.pathname ?? '(bad-url)';
async function serveRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = requestUrl(req.url, `http://${HOST}:${String(PORT)}`);
  if (url === null) {
    answerFailure(res, 400);
    return;
  }
  if (url.pathname.startsWith('/api/brain/')) {
    const origin = req.headers.origin;
    if (req.method === 'POST' && has(origin) && !ORIGINS.has(origin)) {
      sendJson(res, 403, { error: 'Bad origin' });
      return;
    }
    const sub = url.pathname.slice('/api/brain/'.length);
    if (!/^(health|devices|projects|sessions|sync|handoffs|handoff)$/.test(sub)) {
      sendJson(res, 404, { error: 'Unknown brain path' });
      return;
    }
    const isPost = sub === 'sync' || sub === 'handoff';
    if (isPost !== (req.method === 'POST')) {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    const target = brainTarget();
    const { request, opts } = brainOptions(target, req.method ?? 'GET', `/api/${sub}${url.search}`, 60000);
    const preq = request(opts, (pres) => {
      res.writeHead(pres.statusCode ?? 502, { 'Content-Type': 'application/json' });
      pres.pipe(res);
    });
    preq.on('error', () => {
      sendJson(res, 503, {
        error: target.cloud
          ? `Your cloud brain at ${target.url.host} does not answer.`
          : `Central brain is not running. Start it: ${python().display} brain/brain.py serve`,
      });
    });
    preq.on('timeout', () => preq.destroy());
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c: Buffer) => {
        body += c.toString();
        if (body.length > 1e5) req.destroy();
      });
      req.on('end', () => {
        if (sub === 'handoff') {
          try {
            const j = asObj(JSON.parse(body || '{}')) ?? {};
            j['panel_url'] = `http://${HOST}:${String(PORT)}`;
            body = JSON.stringify(j);
          } catch {
            body = '{}';
          }
        }
        preq.end(body);
      });
      return;
    }
    preq.end();
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/hook') {
    if (!fromThisMac(req) || has(req.headers.origin)) {
      sendJson(res, 403, { error: 'Local hooks only' });
      return;
    }
    let body = '';
    req.on('data', (c: Buffer) => {
      body += c.toString();
      if (body.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      let payload: Json;
      try {
        payload = asObj(JSON.parse(body || '{}')) ?? {};
      } catch {
        payload = {};
      }
      const event = (url.searchParams.get('event') ?? '') || asText(payload['hook_event_name']);
      const pane = asText(req.headers['x-pane']);
      onHook(event, pane, payload as HookPayload).catch(() => undefined);
      onPermNeed(event, pane, payload as HookPayload).catch(() => undefined);
      sendJson(res, 200, {});
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/peerNew') {
    await handlePeerNew(req, res);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/peerCancel') {
    await handlePeerCancel(req, res);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/peerUpdate') {
    await handlePeerUpdate(req, res);
    return;
  }
  if (url.pathname.startsWith('/api/peerFetch')) {
    await handlePeerFetch(req, res, url);
    return;
  }
  if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
    const origin = req.headers.origin;
    if (has(origin) && !ORIGINS.has(origin)) {
      sendJson(res, 403, { error: 'Bad origin' });
      return;
    }
    let body = '';
    const max = url.pathname === '/api/upload' ? Attachments.MAX_UPLOAD_BODY + 4096 : 1e6;
    let tooLarge = false;
    req.on('data', (c: Buffer) => {
      if (tooLarge) return;
      body += c.toString();
      if (body.length > max) {
        tooLarge = true;
        body = '';
        res.on('finish', () => req.destroy());
        sendJson(res, 413, {
          error: url.pathname === '/api/upload' ? 'The file is larger than 20 MB' : 'Request too large',
        });
      }
    });
    req.on('end', () => {
      void (async () => {
        if (tooLarge) return;
        const name = url.pathname.slice(5);
        if (name === 'updateHelper' || name === 'updateAll') {
          try {
            const args = asObj(body ? JSON.parse(body) : {}) ?? {};
            sendJson(res, 200, name === 'updateAll' ? updateAllAction(req) : updateAction(args, req));
          } catch (e) {
            sendJson(res, 400, errorReply(e));
          }
          return;
        }
        if (LocalAuth.CALLS.has(name)) {
          if (viaRemote.has(req) || !fromThisMac(req)) {
            sendJson(res, 403, { error: 'This runs only on the computer itself' });
            return;
          }
          try {
            const r = await localAuthCall(name, asObj(body ? JSON.parse(body) : {}) ?? {});
            sendJson(res, r.status, r.json);
          } catch (e) {
            sendJson(res, 400, errorReply(e));
          }
          return;
        }
        if (name === 'perfReport') {
          try {
            sendJson(res, 200, {
              taken: Perf.takeReport(body ? JSON.parse(body) : {}, { stats: clientStats, log: perfLog }),
            });
          } catch (e) {
            sendJson(res, 400, errorReply(e));
          }
          return;
        }
        if (name === 'fetchResult' || name === 'fetchCancel') {
          try {
            const args = asObj(body ? JSON.parse(body) : {}) ?? {};
            sendJson(res, 200, fetchAction(name, args, req));
          } catch (e) {
            sendJson(res, 400, errorReply(e));
          }
          return;
        }
        const action = Object.hasOwn(actions, name) ? actions[name] : undefined;
        if (!action) {
          sendJson(res, 404, { error: 'Unknown action' });
          return;
        }
        if (name === 'setupFix' && !fromThisMac(req)) {
          sendJson(res, 403, { error: 'Fixes run only from this computer' });
          return;
        }
        if (LOCAL_ONLY.has(name) && (viaRemote.has(req) || !fromThisMac(req))) {
          sendJson(res, 403, { error: 'Pairing runs only on this computer' });
          return;
        }
        if (RemoteNew.ownerOnlyAction(name) && viaRemote.has(req)) {
          sendJson(res, 403, { error: 'This runs only on the computer itself' });
          return;
        }
        try {
          const parsed: unknown = body ? JSON.parse(body) : {};
          const args = asObj(parsed) ?? {};
          if (fromThisMac(req) && !viaRemote.has(req)) ownAppArgs.add(args);
          if (holdGuarded(req, res, name, args)) return;
          if (name === 'new') {
            const device = asText(args['device']);
            const where = RemoteNew.routeNew({
              device,
              localDevice: LOCAL_DEVICE,
              fromThisMac: fromThisMac(req),
              viaRemote: viaRemote.has(req),
              peer: peerSet.get(device)?.view(),
            });
            if (where === 'helper') {
              sendJson(res, 200, startRemoteNew(args));
              return;
            }
            const result = await Once.newRequest(newOnce, args, async (a) => (await action(a)) ?? {});
            pollSoon(200);
            sendJson(res, 200, Once.newReply(result));
            return;
          }
          const tidyRoute = PeerTidy.route(name, args, {
            localDevice: LOCAL_DEVICE,
            fromOwnComputer: () => fromOwnComputer(req),
          });
          if (!tidyRoute.here) {
            const r =
              'forward' in tidyRoute
                ? await forwardToPeer(tidyRoute.forward)
                : { status: tidyRoute.status, json: { error: tidyRoute.error } };
            sendJson(res, r.status, r.json);
            return;
          }
          if (Peer.isRemoteId(args['id']) && fromOwnComputer(req)) {
            sendJson(res, 400, { error: 'No such session' });
            return;
          }
          if (name === 'close' && cancelRemoteNew(asText(args['id']))) {
            sendJson(res, 200, {});
            return;
          }
          if (Peer.isRemoteId(args['id'])) {
            const r = await peerAction(name, args);
            sendJson(res, r.status, r.json);
            return;
          }
          const refused = await WindowTarget.checkTarget(
            name,
            args['id'],
            () => new Set(snapshot.sessions.map((x) => x.id)),
            poll,
          );
          if (refused !== null) {
            sendJson(res, 400, { error: refused });
            return;
          }
          const result =
            name === 'queue'
              ? await Once.queueRequest(queueOnce, args, async (a) => (await action(a)) ?? {})
              : await action(args);
          if (PollGate.pollAfterAction(name)) pollSoon(200);
          sendJson(res, 200, result ?? {});
        } catch (e) {
          sendJson(res, 400, errorReply(e));
        }
      })();
    });
    return;
  }
  if (url.pathname === '/api/history') {
    sendJson(res, 200, history(url.searchParams.get('folder') ?? ''));
    return;
  }
  if (url.pathname === '/api/peerLinks') {
    if (!Peer.mayListLinks({ viaRemote: viaRemote.has(req) })) {
      sendJson(res, 403, { error: 'Only a paired phone can read the links of your other computers' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, Peer.linksAnswer(peerSet.links(), peerFetch.synced));
    return;
  }
  if (url.pathname === '/api/closed') {
    if (!Closed.mayRead({ host: req.headers.host, viaRemote: viaRemote.has(req) })) {
      sendJson(res, 403, { error: 'Only this computer and your paired devices can read closed sessions' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, { closed: await closedSessions() });
    return;
  }
  if (url.pathname === '/api/folders') {
    sendJson(res, 200, recentFolders());
    return;
  }
  if (url.pathname === '/api/agents') {
    sendJson(res, 200, agentsView());
    return;
  }
  if (url.pathname === '/api/commands') {
    if (crossSite(req.headers)) {
      sendJson(res, 403, { error: 'Cross-site request' });
      return;
    }
    const sessions = snapshot.sessions.filter((s) => isDir(s.folder));
    try {
      const commands = await Commands.listFor(commandLists, url.searchParams.get('agent') ?? '', {
        fallback: Agents.defaultProvider().id,
        base: defaultFolder(),
        sessions,
      });
      sendJson(res, 200, { commands });
    } catch (error) {
      sendJson(res, 200, { commands: [], error: errMsg(error) });
    }
    return;
  }
  if (url.pathname === '/api/state') {
    sendJson(res, 200, fromOwnComputer(req) ? peerStateOut() : stateOut());
    return;
  }
  if (url.pathname === '/api/peers') {
    sendJson(res, 200, { peers: peersView() });
    return;
  }
  if (url.pathname === '/api/perf') {
    sendJson(res, 200, {
      since: perfSince,
      pushes: { total: pushWatch.total, same: pushWatch.same },
      stats: perfStats.view(),
      clients: clientStats.view(),
      recent: perfLog.recent(Number(url.searchParams.get('limit') ?? '200') || 200),
    });
    return;
  }
  if (url.pathname === '/api/setup') {
    sendJson(res, 200, await setupView());
    return;
  }
  if (url.pathname === '/api/settings') {
    const computerAgents = new Map(brainDevices.map((d) => [d.name, d.reports]));
    sendJson(
      res,
      200,
      SettingsView.settingsView(await setupView(), {
        agents: reportsNow(),
        computerAgents,
        order: readOrder(AGENT_ORDER_FILE),
        speech: speechStore.available ? { url: (await speechStore.get())?.url ?? '' } : null,
      }),
    );
    return;
  }
  if (url.pathname === '/api/speech') {
    if (
      !Speech.mayRead({
        viaRemote: viaRemote.has(req),
        phone: phoneRequests.has(req),
        thisMac: fromThisMac(req),
        host: req.headers.host,
        origin: req.headers.origin,
        origins: ORIGINS,
      })
    ) {
      sendJson(res, 403, { error: 'Only this computer and its paired phone read the speech server' });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(Speech.reply(await speechStore.get())));
    return;
  }
  if (url.pathname === '/api/deviceList') {
    sendJson(res, 200, await deviceList());
    return;
  }
  if (url.pathname === '/api/setupOutside') {
    sendJson(res, 200, await setupOutsideView());
    return;
  }
  if (url.pathname === '/api/permissions') {
    sendJson(res, 200, { checks: Permissions.checks(await Permissions.state({ tmuxArgs: INST.tmuxArgs })) });
    return;
  }
  if (url.pathname === '/api/setupDiagnostics') {
    const brainOk = env('CC_PANEL_NO_BRAIN') ? null : await brainUp().catch(() => false);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(Setup.diagnostics({ home: INST.home, logFile: path.join(INST.home, 'server.log'), brainUp: brainOk }));
    return;
  }
  if (url.pathname === '/' && !setupState().done) {
    res.writeHead(302, { Location: '/setup.html' });
    res.end();
    return;
  }
  if (Peer.READS.has(url.pathname) && Peer.isRemoteId(url.searchParams.get('win'))) {
    const decision = PeerMux.remoteRead({
      gated: Peer.CHANGES_READS.has(url.pathname),
      fromOwnComputer: fromOwnComputer(req),
      changesOk: PeerMux.changesAllowed({
        viaRemote: viaRemote.has(req),
        fromThisMac: fromThisMac(req),
        headersOk: Changes.requestAllowed(req.headers, PORT),
      }),
    });
    if (decision === 'loop') {
      sendJson(res, 404, { error: 'No such session' });
      return;
    }
    if (decision === 'refuse') {
      sendJson(res, 403, { error: 'Bad origin' });
      return;
    }
    const scope = PeerMux.forwardScope({ viaRemote: viaRemote.has(req) });
    const scoped = Peer.CHANGES_READS.has(url.pathname) && scope !== null;
    if (scoped) url.searchParams.set('scope', scope);
    await peerRead(url, res, scoped);
    return;
  }
  if (url.pathname === '/api/chat') {
    const win = url.searchParams.get('win') ?? '';
    const c = chatFor(win);
    if (!c) {
      const code = missingChatStatus(snapshot, restoring);
      sendJson(res, code, { error: code === 404 ? 'No such session' : 'Sessions are loading' });
      return;
    }
    const before = url.searchParams.get('before');
    if (before !== null) {
      if (crossSite(req.headers)) {
        sendJson(res, 403, { error: 'Cross-site request' });
        return;
      }
      const ts = transcriptSession(win);
      const route = ts ? olderRead(ts, before) : { kind: 'none' as const };
      if (route.kind === 'bad') {
        sendJson(res, 400, { error: 'before must be an item id' });
        return;
      }
      if (route.kind === 'none') {
        sendJson(res, 200, { items: [], more: false });
        return;
      }
      const { file, reader } = route;
      const asked = PhonePages.pageLimit(url.searchParams.get('limit'));
      const count = asked ?? 200;
      if (asked !== undefined && url.searchParams.get('media') === '1') {
        const hit = PhonePages.windowBefore(c.items, before, count, c.more === true);
        if (hit !== null) {
          sendJson(res, 200, olderPages.add(c.sid, before, hit, { home: os.homedir(), allowDirs: [ATTACH_DIR] }));
          return;
        }
      }
      const read = transcriptReads.run(`before:${file}:${before}:${String(count)}`, () =>
        reader.before(file, before, count),
      );
      if (url.searchParams.get('media') === '1' && read !== null) {
        let page: Awaited<ReturnType<TranscriptReader['before']>>;
        try {
          page = await read;
        } catch {
          sendJson(res, 500, { error: 'Could not read the transcript' });
          return;
        }
        sendJson(res, 200, olderPages.add(c.sid, before, page, { home: os.homedir(), allowDirs: [ATTACH_DIR] }));
        return;
      }
      await sendRead(res, read);
      return;
    }
    const st = snapshot.sessions.find((x) => x.id === win)?.state ?? '';
    const waiting = echoes.forChat(win, c.items, Date.now(), hookRecs.has(win) || st !== 'working');
    const queued = Queue.queuedView(pending.get(win), typingInto.has(win));
    if (Number(url.searchParams.get('since')) === c.mtime && c.mtime) {
      sendJson(res, 200, { unchanged: true, mtime: c.mtime, pending: waiting, queued });
      return;
    }
    if (url.searchParams.get('media') === '1') {
      const items = phoneViewFor(c).items as PhoneItem[];
      const revs = revisionsFor(c.sid).update(items);
      const rev = url.searchParams.get('rev');
      const paged = PhonePages.pagedQuery(url.searchParams);
      sendJson(res, 200, { ...PhonePages.phoneChatAnswer(c, items, revs, rev, waiting, paged), queued });
      return;
    }
    sendJson(res, 200, { ...c, pending: waiting, queued });
    return;
  }
  if (url.pathname === '/api/media') {
    const c = chatFor(url.searchParams.get('win') ?? '');
    const mid = url.searchParams.get('id') ?? '';
    const m = c ? olderPages.media(c.sid, phoneViewFor(c).media, mid) : undefined;
    if (!m) {
      sendJson(res, 404, { error: 'No such image in this session' });
      return;
    }
    const id = Media.mediaId(m.b64);
    const mime = SAFE_IMAGE_MIME.test(m.mime) ? m.mime : 'application/octet-stream';
    const data = Buffer.from(m.b64, 'base64');
    const full = (): void => {
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': data.length,
        'Cache-Control': 'private, max-age=31536000, immutable',
        ...SAFE_FILE_HEADERS,
      });
      res.end(data);
    };
    const px = url.searchParams.get('size') === 'thumb' ? Number(url.searchParams.get('px')) || 480 : 0;
    const dim = Media.imageSize(data);
    if (!px || !Thumb.canPreview() || data.length < 48 * 1024 || (dim && Math.max(dim.w, dim.h) <= px)) {
      full();
      return;
    }
    const src = path.join(Thumb.CACHE, `media-${id}.${((mime.split('/')[1] ?? '') || 'png').replace('jpeg', 'jpg')}`);
    try {
      if (!fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(src), { recursive: true });
        fs.writeFileSync(src, data);
      }
    } catch {
      full();
      return;
    }
    Thumb.imageThumb(src, px).then((out) => {
      sendThumb(res, out);
    }, full);
    return;
  }
  if (url.pathname === '/api/file') {
    const c = chatFor(url.searchParams.get('win') ?? '');
    if (!c) {
      sendJson(res, 404, { error: 'No such session' });
      return;
    }
    if (url.searchParams.get('check') === '1') {
      const k = Media.checkOpen(
        url.searchParams.get('path') ?? '',
        (p) => wasSentFile(c.items, p),
        phoneViewFor(c).named,
        { home: os.homedir(), allowDirs: [ATTACH_DIR] },
      );
      if ('error' in k) sendJson(res, k.code, { error: k.error });
      else sendJson(res, 200, k);
      return;
    }
    const named = olderPages.named(c.sid, phoneViewFor(c).named);
    const r = Media.checkFile(url.searchParams.get('path') ?? '', named, {
      home: os.homedir(),
      allowDirs: [ATTACH_DIR],
    });
    if ('error' in r) {
      sendJson(res, r.code, { error: r.error });
      return;
    }
    const thumbPx = url.searchParams.get('thumb');
    const ext = Media.extOf(r.real);
    if (has(thumbPx)) {
      const image = Media.IMAGE_EXT.has(ext);
      const id = `${r.real}\0${String(r.mtime)}\0${String(r.size)}`;
      const hit = Thumb.cachedThumb(id, thumbPx, image);
      if (hit) {
        fs.close(r.fd, () => undefined);
        sendThumb(res, hit);
        return;
      }
      if (!Thumb.canPreview()) {
        fs.close(r.fd, () => undefined);
        sendJson(res, 404, { error: 'No preview' });
        return;
      }
      withCopy(r.fd, ext, (copy) =>
        (image ? Thumb.imageThumb(copy, thumbPx, id) : Thumb.thumbnail(copy, thumbPx, id)).then((out) => {
          sendThumb(res, out);
        }),
      )
        .catch(() => {
          sendJson(res, 404, { error: 'No preview' });
        })
        .finally(() => {
          fs.close(r.fd, () => undefined);
        });
      return;
    }
    const mime = /^(text\/html|image\/svg|text\/xml)/.test(r.mime) ? 'text/plain; charset=utf-8' : r.mime;
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': r.size,
      'Cache-Control': 'private, max-age=60',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(r.real))}`,
      ...SAFE_FILE_HEADERS,
    });
    fs.createReadStream('', { fd: r.fd, autoClose: true }).pipe(res);
    return;
  }
  if (url.pathname === '/api/sessionFile') {
    const allowed = PeerMux.changesAllowed({
      viaRemote: viaRemote.has(req),
      fromThisMac: fromThisMac(req),
      headersOk: Changes.requestAllowed(req.headers, PORT),
    });
    if (!allowed) {
      sendJson(res, 403, { error: 'Bad origin' });
      return;
    }
    const s = snapshot.sessions.find((x) => x.id === (url.searchParams.get('win') ?? ''));
    if (!s) {
      sendJson(res, 404, { error: 'No such session' });
      return;
    }
    try {
      const r = await SessionFile.readSessionFile(s.folder, url.searchParams.get('path') ?? '');
      if ('error' in r) sendJson(res, r.code, { error: r.error });
      else sendJson(res, 200, PeerMux.markScoped(r, true));
    } catch (error) {
      sendJson(res, 500, { error: errMsg(error) });
    }
    return;
  }
  if (url.pathname === '/api/files') {
    const allowed = PeerMux.changesAllowed({
      viaRemote: viaRemote.has(req),
      fromThisMac: fromThisMac(req),
      headersOk: Changes.requestAllowed(req.headers, PORT),
    });
    if (!allowed) {
      sendJson(res, 403, { error: 'Bad origin' });
      return;
    }
    const s = snapshot.sessions.find((x) => x.id === (url.searchParams.get('win') ?? ''));
    if (!s) {
      sendJson(res, 404, { error: 'No such session' });
      return;
    }
    const onlyFolder = PeerMux.onlyFolder({
      viaRemote: viaRemote.has(req),
      fromOwnComputer: fromOwnComputer(req),
      scope: url.searchParams.get('scope'),
    });
    try {
      const r = await folderLists(s.folder);
      if ('error' in r) sendJson(res, r.code, { error: r.error });
      else sendJson(res, 200, PeerMux.markScoped(r, onlyFolder));
    } catch (error) {
      sendJson(res, 500, { error: errMsg(error) });
    }
    return;
  }
  if (url.pathname === '/api/changes') {
    const allowed = PeerMux.changesAllowed({
      viaRemote: viaRemote.has(req),
      fromThisMac: fromThisMac(req),
      headersOk: Changes.requestAllowed(req.headers, PORT),
    });
    if (!allowed) {
      sendJson(res, 403, { error: 'Bad origin' });
      return;
    }
    const s = snapshot.sessions.find((x) => x.id === (url.searchParams.get('win') ?? ''));
    if (!s) {
      sendJson(res, 404, { error: 'No such session' });
      return;
    }
    const p = url.searchParams.get('path');
    const scope = {
      onlyFolder: PeerMux.onlyFolder({
        viaRemote: viaRemote.has(req),
        fromOwnComputer: fromOwnComputer(req),
        scope: url.searchParams.get('scope'),
      }),
    };
    try {
      const mark = (v: object): object => PeerMux.markScoped(v, scope.onlyFolder);
      if (p === null)
        sendJson(res, 200, mark({ folder: s.folder, ...(await Changes.listChanges(s.folder, undefined, scope)) }));
      else {
        const r = await Changes.fileSides(s.folder, p, undefined, scope);
        if ('error' in r) sendJson(res, r.code, { error: r.error });
        else if (r.old === null && r.new === null) sendJson(res, 200, mark(r));
        else {
          const { old, new: now, ...meta } = r;
          const wantColors = url.searchParams.get('colors') === '1';
          const job = wantColors
            ? DiffView.colorsInWorker(old ?? '', now ?? '', path.extname(r.path).slice(1), s.id)
            : DiffView.diffInWorker(old ?? '', now ?? '', s.id);
          res.on('close', job.cancel);
          try {
            const out = await job.done;
            sendJson(res, 200, mark(wantColors ? { colors: out } : { ...meta, ...(out as DiffView.FileDiff) }));
          } catch (error) {
            sendJson(res, error instanceof DiffView.QueueFull ? 503 : 500, { error: errMsg(error) });
          }
        }
      }
    } catch (error) {
      sendJson(res, 500, { error: errMsg(error) });
    }
    return;
  }
  if (url.pathname === '/api/toolResult') {
    const c = chatFor(url.searchParams.get('win') ?? '');
    const id = url.searchParams.get('id') ?? '';
    let t: ToolBlock | null = null;
    for (const it of c?.items ?? []) for (const b of blocksOf(it)) if (b.type === 'tool' && b.id === id) t = b;
    const ts = transcriptSession(url.searchParams.get('win') ?? '');
    const tr = ts ? toolRead(ts, id) : null;
    if (!t && tr !== null) {
      if (crossSite(req.headers)) {
        sendJson(res, 403, { error: 'Cross-site request' });
        return;
      }
      const { file, reader } = tr;
      const read = transcriptReads.run(`tool:${file}:${id}`, () => reader.tool(file, id));
      if (read === null) {
        sendJson(res, 503, { error: 'Busy reading other transcripts; try again' });
        return;
      }
      try {
        t = await read;
      } catch {
        sendJson(res, 500, { error: 'Could not read the transcript' });
        return;
      }
    }
    if (!t) {
      sendJson(res, 404, { error: 'No such tool call' });
      return;
    }
    const input = asObj(t.input) ?? {};
    const out: { result: unknown; write?: string; patch?: unknown[] } = {
      result: typeof t.fullResult === 'string' ? t.fullResult : truthy(t.result) ? t.result : '',
    };
    const content = input['content'];
    if (t.name === 'Write' && typeof content === 'string') out.write = content.slice(0, 512 * 1024);
    const sp = asObj(t.toolUseResult)?.['structuredPatch'];
    if (Array.isArray(sp))
      out.patch = (sp as PatchHunk[]).slice(0, 200).map((h) => ({
        oldStart: h.oldStart,
        newStart: h.newStart,
        lines: (h.lines ?? []).slice(0, 5000),
      }));
    sendJson(res, 200, out);
    return;
  }
  if (url.pathname === '/api/thumb') {
    const p = path.resolve(url.searchParams.get('path') ?? '');
    if (!p.startsWith(ATTACH_DIR + path.sep) || !ATTACH_EXT.test(p)) {
      sendEmpty(res, 403);
      return;
    }
    Thumb.thumbnail(p, url.searchParams.get('size') ?? undefined).then(
      (png) => {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=86400' });
        fs.createReadStream(png).pipe(res);
      },
      () => {
        sendEmpty(res, 404);
      },
    );
    return;
  }
  if (url.pathname === '/api/sent') {
    const c = chatFor(url.searchParams.get('win') ?? '');
    const p = path.resolve(url.searchParams.get('path') ?? '');
    if (!c || !IMAGE_EXT.test(p) || !wasSent(c.items, p)) {
      sendEmpty(res, 403);
      return;
    }
    fs.readFile(p, (err, data) => {
      if (err) {
        sendEmpty(res, 404);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'image/' + path.extname(p).slice(1).toLowerCase().replace('jpg', 'jpeg'),
        'Cache-Control': 'max-age=3600',
      });
      res.end(data);
    });
    return;
  }
  if (url.pathname === '/api/attachment') {
    void Attachments.attachmentFile(url.searchParams.get('path') ?? '', ATTACH_DIR).then((r) => {
      if ('code' in r) {
        sendEmpty(res, r.code);
        return;
      }
      fs.readFile(r.real, (err, data) => {
        if (err) {
          sendEmpty(res, 404);
          return;
        }
        res.writeHead(200, r.headers);
        res.end(data);
      });
    });
    return;
  }

  const dirKey = Object.keys(STATIC_DIRS).find((k) => url.pathname.startsWith(k));
  const dirPath = dirKey === undefined ? undefined : STATIC_DIRS[dirKey];
  const staticPath = STATIC[url.pathname];
  let file: string;
  if (dirPath !== undefined) file = path.join(ROOT, dirPath, path.basename(url.pathname));
  else if (staticPath !== undefined) file = path.join(ROOT, staticPath);
  else file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(ROOT)) {
    sendEmpty(res, 403);
    return;
  }
  const tsFile = file.endsWith('.js') && file.startsWith(PUBLIC + path.sep) ? file.slice(0, -3) + '.ts' : '';
  if (tsFile && fs.existsSync(tsFile)) {
    let code: string;
    try {
      code = browserScript(tsFile);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', ...FRAME_HEADERS });
      res.end(`cannot serve ${path.basename(tsFile)}: ${errMsg(e)}`);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store', ...FRAME_HEADERS });
    res.end(code);
    return;
  }
  const vendor = dirPath !== undefined || staticPath !== undefined;
  fs.stat(file, (statErr, st) => {
    const req0 = { vendor, file, st: statErr ? null : st, ifNoneMatch: req.headers['if-none-match'] };
    const early = StaticCache.before(req0, staticTags);
    if (early !== null) {
      res.writeHead(early.status, { ...early.headers, ...FRAME_HEADERS });
      res.end();
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, FRAME_HEADERS);
        res.end('not found');
        return;
      }
      const a = StaticCache.after(req0, data, staticTags);
      if (a.status === 304) {
        res.writeHead(304, { ...a.headers, ...FRAME_HEADERS });
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
        ...a.headers,
        ...FRAME_HEADERS,
      });
      res.end(data);
    });
  });
}
type ChatItem = Chat['items'][number];
interface ToolBlock {
  type: string;
  id?: string | undefined;
  name?: string | undefined;
  result?: unknown;
  fullResult?: unknown;
  input?: unknown;
  toolUseResult?: unknown;
}
interface PatchHunk {
  oldStart?: number;
  newStart?: number;
  lines?: string[];
}
const blocksOf = (it: ChatItem): ToolBlock[] => ('blocks' in it ? it.blocks : []);
const server = http.createServer((req, res) => {
  void handleRequest(req, res);
});

const stateClients = new Set<WebSocket>();
const pushGate = new PollGate.PushGate();
function broadcast(): void {
  const t0 = performance.now();
  const { key, msg } = Perf.during('push', () => Perf.stateMessage(stateOut()));
  const send = pushGate.send(key, Date.now());
  let n = 0;
  if (send)
    for (const ws of stateClients)
      if (ws.readyState === 1) {
        ws.send(msg);
        n++;
      }
  const ms = performance.now() - t0;
  const same = pushWatch.note(key);
  const bytes = Buffer.byteLength(msg);
  perfStats.add(send ? (same ? 'push (keep-alive)' : 'push (changed)') : 'push (skipped, same content)', ms, bytes);
  if (ms > Perf.SLOW.push) perfLog.add({ src: 'server', kind: 'push', ms, bytes, n });
  for (const c of peerConns) c.push();
}

const peerConns = new Set<PeerMux.Served>();
const peerWss = new WebSocketServer({ noServer: true, maxPayload: PeerMux.LIMITS.frame, perMessageDeflate: false });
const peerHttp = http.createServer((req, res) => {
  viaRemote.add(req);
  logRemote('peer connection', req);
  void handleRequest(req, res);
});
const peerTermCount = { n: 0 };
const secretCache = { value: '', at: 0 };
const peerTokenCache = { value: '', at: 0 };
function peerToken(): string {
  const now = Date.now();
  if (now - peerTokenCache.at > 1000) {
    peerTokenCache.value = RemoteNew.loadSecret(INST.home, 'peer-token');
    peerTokenCache.at = now;
  }
  return peerTokenCache.value;
}
function peerSecret(): string {
  const now = Date.now();
  if (now - secretCache.at > 1000) {
    secretCache.value = RemoteNew.loadSecret(INST.home);
    secretCache.at = now;
  }
  return secretCache.value;
}
function servePeerConn(ws: WebSocket, auth: { secret: string; token: string }): void {
  const conn = PeerMux.servePeer(ws, {
    state: peerStateOut,
    valid: () => (auth.token === remote.token || auth.token === peerToken()) && peerSecret() === auth.secret,
    termCount: peerTermCount,
    openTerm: (win, size, onData, onEnd) => attachTerm(win, size, onData, onEnd, { scoped: true }),
    request: (method, apiPath, body, signal) =>
      PeerMux.memoryRequest(peerHttp, {
        method,
        path: apiPath,
        headers: { [Peer.PEER_HEADER]: auth.secret },
        body,
        signal,
      }),
  });
  peerConns.add(conn);
  ws.on('close', () => peerConns.delete(conn));
}

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
  const origin = req.headers.origin;
  if (origin === undefined || !ORIGINS.has(origin)) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

const messageString = (raw: Buffer | ArrayBuffer | Buffer[]): string => {
  if (Buffer.isBuffer(raw)) return raw.toString();
  if (Array.isArray(raw)) return Buffer.concat(raw).toString();
  return Buffer.from(raw).toString();
};

let viewSeq = 0;
function attachTerm(
  win: string,
  size: { cols: number; rows: number },
  onData: (d: string) => void,
  onEnd: (error: string) => void,
  { scoped = false } = {},
): PeerMux.Term {
  if (BACKEND.attach) {
    const view = BACKEND.attach(win, size, onData, onEnd);
    return {
      write: (msg) => {
        Backend.termMessage(msg, view);
      },
      close: () => {
        view.close();
      },
    };
  }
  if (scoped && (BACKEND.runSync(['display-message', '-p', '-t', win, '#{window_id}']) ?? '').trim() !== win) {
    onEnd('no such window');
    return { write: () => undefined, close: () => undefined };
  }
  const view = `ccview-${String(process.pid)}-${String(++viewSeq)}`;
  const term = pty.spawn('tmux', [...INST.tmuxArgs, ...Backend.tmuxViewArgs(S, view, win, scoped)], {
    name: 'xterm-256color',
    cols: size.cols,
    rows: size.rows,
    cwd: HOME,
    env: { ...process.env, TERM: 'xterm-256color', LANG: env('LANG') || 'en_US.UTF-8' },
  });
  let closed = false;
  term.onData(onData);
  term.onExit(() => {
    if (!closed) onEnd('');
  });
  return {
    write: (msg) => {
      Backend.termMessage(msg, term);
    },
    close: () => {
      if (closed) return;
      closed = true;
      try {
        term.kill();
      } catch {}
      void tmux(['kill-session', '-t', view]);
    },
  };
}

const remoteTerms = PeerMux.createRemoteTerms((device) => peerSet.get(device));

wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
  const url = requestUrl(req.url, `http://${HOST}:${String(PORT)}`);
  if (url === null) {
    ws.close(1008, 'bad url');
    return;
  }
  if (url.pathname === '/ws/state') {
    stateClients.add(ws);
    if (url.searchParams.get('app') === '1' && !viaRemote.has(req)) {
      appSockets.add(ws);
      ws.on('close', () => appSockets.delete(ws));
    }
    if (url.searchParams.get('page') === '1' && !viaRemote.has(req) && fromThisMac(req)) {
      localPages.add(ws);
      ws.on('close', () => localPages.delete(ws));
      if (process.platform === 'win32') ws.send(JSON.stringify({ type: 'pageKey', key: PAGE_KEY }));
    }
    ws.send(JSON.stringify({ type: 'state', ...stateOut() }));
    ws.on('close', () => stateClients.delete(ws));
    announceJoins();
    return;
  }
  if (url.pathname === PeerMux.PATH) {
    ws.close(1008, 'refused');
    return;
  }
  if (url.pathname === '/ws/term') {
    if (viaRemote.has(req)) {
      ws.close(1008, 'local only');
      return;
    }
    const win = url.searchParams.get('win') ?? '';
    const size = PeerMux.termSize(url.searchParams.get('cols'), url.searchParams.get('rows'));
    const toPage = (d: string): void => {
      if (ws.readyState === 1) ws.send(d);
    };
    const closePage = (): void => {
      try {
        ws.close();
      } catch {}
    };
    const rid = Peer.parseRemoteId(win);
    if (rid && /^@\d+$/.test(rid.id)) {
      remoteTerms.open(
        {
          write: toPage,
          close: closePage,
          onMessage: (fn) => {
            ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
              fn(messageString(raw));
            });
          },
          onClose: (fn) => {
            ws.on('close', fn);
          },
        },
        rid.device,
        rid.id,
        size,
      );
      return;
    }
    if (!/^@\d+$/.test(win)) {
      ws.close();
      return;
    }
    const term = attachTerm(win, size, toPage, closePage);
    ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      term.write(messageString(raw));
    });
    ws.on('close', () => {
      term.close();
    });
    return;
  }
  ws.close();
});

ensureSession();
void (async () => {
  if (INST.mux) return;
  const out = (await tmux(['list-sessions', '-F', '#{session_name}'])) ?? '';
  for (const s of out.split('\n')) {
    const m = /^ccview-(?:native-)?(\d+)/.exec(s);
    if (m && !alive(Number(m[1]))) await tmux(['kill-session', '-t', s]);
  }
})();
void tmux(['set-option', '-g', '-t', S, 'history-limit', '50000']);
setInterval(() => {
  void poll();
}, 1500);
setInterval(() => {
  broadcast();
}, PollGate.KEEPALIVE_MS);
setInterval(() => {
  void scanElsewhere();
}, 5000);
{
  const error = Desktop.protectDirs([INST.home, BRAIN_DIR], { create: [INST.home] });
  if (error) console.log(`private folders: ${error}`);
}
void scanElsewhere().then(poll);
server.listen(PORT, HOST, () => {
  console.log(`thoth on http://${HOST}:${String(PORT)}`);
});

const MOVE_FILE = path.join(INST.home, 'launcher-move.json');
void (async () => {
  if (process.platform !== 'darwin') return;
  if (launchedByThoth) console.log('tcc move: started by Thoth.app (sessions get its macOS permissions)');
  if (launchedByThoth || process.ppid !== 1 || !TccMove.isServerJob(process.env)) return;
  let last = 0;
  try {
    last = (JSON.parse(fs.readFileSync(MOVE_FILE, 'utf8')) as { at?: number }).at ?? 0;
  } catch {}
  if (Date.now() - last < 3_600_000) return;
  const svc = path.join(ROOT, 'scripts', 'services.sh');
  const wants = await new Promise<boolean>((resolve) => {
    execFile('/bin/bash', [svc, 'wants-launcher'], (e) => {
      resolve(e === null);
    });
  });
  if (!wants) return;
  fs.writeFileSync(MOVE_FILE, JSON.stringify({ at: Date.now() }));
  console.log('tcc move: the server job starts plain node; writing it again to start through Thoth.app');
  const log = fs.openSync(path.join(INST.home, 'launcher-move.log'), 'a');
  spawn('/bin/bash', [svc, 'install-server'], { detached: true, stdio: ['ignore', log, log] }).unref();
  fs.closeSync(log);
})();

async function tccTmuxMove(sessions: Session[]): Promise<void> {
  if (!launchedByThoth || tmuxMoving || tmuxMoveDone) return;
  tmuxMoving = true;
  try {
    const markOut = await tmux(['show-options', '-gqv', TccMove.OPTION]);
    if (markOut === null) {
      tmuxMoveIdlePolls = 0;
      return;
    }
    const mark = markOut.trim();
    if (mark === TccMove.MARK) {
      tmuxMoveDone = true;
      return;
    }
    const names = await tmux(['list-sessions', '-F', '#{session_name}']);
    const clients = await tmux(['list-clients', '-F', '#{client_activity}']);
    if (names === null || clients === null) {
      tmuxMoveIdlePolls = 0;
      return;
    }
    const others = TccMove.otherSessions(names, S);
    const now = Date.now();
    const recent = now - 600_000;
    const busyRoute = new Set(['split', 'routing', 'sending', 'handing-off', 'briefing', 'queued']);
    const idle = TccMove.idleForMove({
      sessions: sessions.filter((x) => !Peer.isRemoteId(x.id)),
      queued: [...pending.values()].reduce((n, q) => n + q.length, 0),
      routing: routes.filter((r) => r.ts > recent && busyRoute.has(r.status ?? '')).length,
      starting: starting.size,
      typing: typingInto.size,
      unsent: sessions.filter((x) => unsentBox.has(x.id)).length,
    });
    tmuxMoveIdlePolls = idle ? tmuxMoveIdlePolls + 1 : 0;
    const d = TccMove.tmuxMove({
      launched: true,
      mark,
      restored: restored && !restoring,
      idle,
      others,
      idlePolls: tmuxMoveIdlePolls,
      quietMs: now - TccMove.lastInput(lastKeysAt, clients),
    });
    if ((d === 'wait' || d === 'shared') && tmuxMoveWaitLogged !== d) {
      tmuxMoveWaitLogged = d;
      console.log(
        d === 'wait'
          ? 'tcc move: the tmux server is from before Thoth.app started the server; restarting it once when no session works'
          : `tcc move: the tmux server also holds ${String(others)} session(s) that are not Thoth's; it is restarted only when they have ended`,
      );
    }
    if (d !== 'restart') return;
    console.log('tcc move: restarting the tmux server once (no session works); the restore keeps the windows and ids');
    tmuxMoveDone = true;
    await tmux(['kill-server']);
    pollSoon(0);
  } finally {
    tmuxMoving = false;
  }
}

const remote = { token: '', pin: '', phoneSeen: 0 };
function logRemote(via: string, req: http.IncomingMessage): void {
  if (env('CC_PANEL_LOG_REMOTE') !== '1') return;
  console.log(`remote request (${via}): ${req.method ?? ''} ${requestPath(req)}`);
}
function remoteGate(req: http.IncomingMessage): boolean {
  const phone = Remote.authorized(req, remote.token);
  if (!phone && !Remote.authorized(req, peerToken())) return false;
  if (phone) {
    remote.phoneSeen = Date.now();
    phoneRequests.add(req);
  }
  const u = requestUrl(req.url, 'http://x');
  if (u === null) return false;
  u.searchParams.delete('token');
  req.url = u.pathname + (u.search || '');
  return true;
}
const remoteListeners = createRemoteListeners({
  handler: (req, res) => {
    if (!remoteGate(req)) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
    viaRemote.add(req);
    logRemote('http', req);
    void handleRequest(req, res);
  },
  upgrade: (req, socket, head) => {
    logRemote('upgrade', req);
    if (!remoteGate(req)) {
      socket.destroy();
      return;
    }
    viaRemote.add(req);
    const pathname = requestPath(req);
    const secret = pathname === PeerMux.PATH ? RemoteNew.loadSecret(INST.home) : '';
    const decision = PeerMux.remoteUpgrade({
      pathname,
      header: req.headers[Peer.PEER_HEADER],
      secret,
      open: peerConns.size,
    });
    if (decision === 'refuse' || decision === 'busy') {
      const status = decision === 'refuse' ? '403 Forbidden' : '503 Service Unavailable';
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    if (decision === 'peer') {
      const auth = { secret, token: Remote.requestToken(req) };
      peerWss.handleUpgrade(req, socket, head, (ws) => {
        servePeerConn(ws, auth);
      });
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  },
  log: (m) => {
    console.log(m);
  },
});
const relayClient = RelayConfig.createRelayClient({
  connect: (stream) => remoteListeners.connect(stream),
  log: (m) => {
    console.log(m);
  },
});
const peerFetch = { skipUntil: 0, synced: false, mesh: false, known: false, postedKey: '' };
function syncRemote(): { changed: boolean; closed: number } {
  if (relayWanted()) {
    try {
      Pairing.turnOn(INST.home);
      RelayConfig.ensureDefault(INST.home);
    } catch (e) {
      console.log(`peers: cannot set up the relay: ${errMsg(e)}`);
    }
  }
  if (!Remote.enabled(INST.home)) {
    remoteListeners.closeAll();
    relayClient.sync(INST.home, false);
    return { changed: false, closed: 0 };
  }
  const token = Remote.loadToken(INST.home);
  let cert: ReturnType<typeof Remote.loadCert> | null = null;
  try {
    cert = Remote.loadCert(INST.home);
  } catch (e) {
    console.log(`remote TLS certificate: ${errMsg(e)}`);
  }
  const changed =
    (remote.token !== '' && token !== remote.token) || (remote.pin !== '' && !!cert && cert.pin !== remote.pin);
  remote.token = token;
  if (cert) {
    remoteListeners.setCert(cert);
    remote.pin = cert.pin;
  }
  let closed = 0;
  if (changed) {
    closed = remoteListeners.dropConnections();
    relayClient.dropTunnels();
    for (const c of peerConns) c.close();
    console.log(`remote access: new pairing token or certificate; closed ${String(closed)} open connection(s)`);
  }
  const port = Number(env('CC_PANEL_REMOTE_PORT') || PORT);
  void remoteListeners.sync(
    Peer.listenPlanFor(
      Setup.lanListeners(setupState()),
      Remote.listenPlan(os.networkInterfaces(), {
        testHost: process.env['CC_PANEL_REMOTE_TEST_HOST'],
        testLanHost: process.env['CC_PANEL_REMOTE_TEST_LAN_HOST'],
      }),
    ),
    port,
  );
  relayClient.sync(INST.home, true);
  return { changed, closed };
}
syncRemote();
setInterval(syncRemote, 30000);

async function removeKeepingData(s: SetupState, name: string, cloud: boolean): Promise<object> {
  let sessions: number;
  if (cloud) {
    const r = await Leave.revokeByName(
      {
        list: async () => {
          const x = await brainRequest('GET', '/api/devices', null);
          return { status: x.status, json: x.json };
        },
        revoke: async (id) => (await brainRequest('POST', `/api/devices/${encodeURIComponent(id)}/revoke`, {})).status,
      },
      name,
    );
    if (!r.ok) throw fail(r.error, r.status);
    sessions = r.sessions;
  } else {
    const list = deviceArray(await brainCall('GET', '/api/devices').catch(() => null)) ?? [];
    const r = Devices.keepLocal(s, name, list);
    if (!r.ok) throw fail(r.error);
    sessions = r.sessions;
    Setup.save(INST.home, s);
    syncDeviceListener();
  }
  updateJobs.forget(name);
  return { ok: true, device: name, kept: true, sessions };
}

function removedHere(host: string): void {
  const which = cloudIdentity()?.which;
  if (which === undefined) return;
  const id = deviceIdentity();
  const agentHub = asText((Devices.readJson(AGENT_DEVICE_FILE) as Devices.DeviceConf | null)?.hub);
  const agent = Leave.agentOnLeave(which, agentHub, id?.hub ?? '', AGENT_DEVICE_FILE);
  leaveLocally(host, 'removed', agent.removeAgent);
}
function rotatePeerSecret(gone: string[], phone: boolean): void {
  fs.rmSync(path.join(INST.home, 'peer-secret'), { force: true });
  fs.rmSync(path.join(INST.home, 'peer-token'), { force: true });
  secretCache.at = 0;
  peerTokenCache.at = 0;
  peerSecret();
  peerToken();
  published.key = '';
  if (phone) {
    Remote.loadToken(INST.home, true);
    fs.rmSync(LEGACY_LINK_FILE, { force: true });
    syncRemote();
    console.log('remote access: a new pairing token (a removed computer may hold the old one): pair the phone again');
  } else {
    remoteListeners.dropConnections();
    relayClient.dropTunnels();
    for (const c of peerConns) c.close();
  }
  console.log(`peers: ${gone.join(', ')} left the brain: a new peer token and secret, the links go out again`);
  void syncPeers();
}
function leftHub(): string {
  const l = asObj(setupState()['left']);
  return asText(l?.['hub']);
}
function leaveLocally(host: string, why: 'left' | 'removed', removeAgent = false): void {
  joinNotice = '';
  const token = deviceIdentity()?.token ?? '';
  Setup.forgetCloud(INST.home, removeAgent ? AGENT_DEVICE_FILE : undefined);
  const s = setupState();
  Setup.leave(s, host, why, Date.now(), token);
  Setup.save(INST.home, s);
  peerSet.sync([]);
  for (const w of updateJobs.waiting()) updateJobs.forget(w.device);
  published.key = '';
  lastDevices = [];
  setJoins([], joinsGen.now());
  syncDeviceListener();
  ensureBrainEvents();
  console.log(`brain: ${why === 'left' ? 'left' : 'removed from'} the cloud brain at ${host}`);
  broadcast();
}

function deviceIdentity(): { hub: string; token: string; device: string } | null {
  const c = Devices.cloudBrain(INST.home, AGENT_DEVICE_FILE);
  return c ? { hub: c.url, token: c.token, device: c.device } : null;
}
function deviceTarget(): BrainTarget | null {
  const id = deviceIdentity();
  return id ? { cloud: true, url: new URL(id.hub), token: id.token } : null;
}
function relayWanted(): boolean {
  const s = setupState();
  const r = Setup.relayNow(
    {
      known: peerFetch.known,
      mesh: peerFetch.mesh,
      joined: deviceIdentity() !== null,
      remoteOn: Remote.enabled(INST.home),
    },
    s,
  );
  if (r.changed) Setup.save(INST.home, s);
  return r.turnOn;
}
const peerLog = { last: '' };
function peerNote(text: string): void {
  if (text === peerLog.last) return;
  peerLog.last = text;
  console.log('peers: ' + text);
}
const published = { key: '', at: 0 };
async function publishPeerLink(
  target: BrainTarget,
  keys: { id?: unknown; key?: unknown }[],
  own: string,
  now: number,
): Promise<void> {
  const relay = RelayConfig.pairingInfo(INST.home);
  if (!relay || !remote.token || !remote.pin) return;
  const link = RemoteNew.withSecret(
    Remote.pairingLink({ hosts: [], port: PORT, pin: remote.pin, token: peerToken(), relay, name: thisComputer() }),
    RemoteNew.loadSecret(INST.home),
  );
  const key = crypto
    .createHash('sha256')
    .update(link + Peer.keysFingerprint(keys) + own)
    .digest('hex');
  if (key === published.key && now - published.at < 10 * 60_000) return;
  const sealed = Peer.sealFor(keys, link, own);
  const r = await brainRequest('POST', '/api/peer/link', { sealed, rev: key }, { target, timeout: 15000 });
  if (r.status !== 200) throw new Error(`the brain answered ${String(r.status)}`);
  if (deviceTarget()?.token !== target.token) return;
  published.key = key;
  published.at = now;
}
async function postPeerKey(target: BrainTarget): Promise<Peer.KeyPair> {
  let kp = Peer.loadKeyPair(INST.home);
  let k = await brainRequest('POST', '/api/peer/key', { key: kp.pub }, { target, timeout: 15000 });
  if (k.status === 409) {
    kp = Peer.loadKeyPair(INST.home, true);
    peerNote('the brain keeps this key for another device; this computer made a new key');
    k = await brainRequest('POST', '/api/peer/key', { key: kp.pub }, { target, timeout: 15000 });
  }
  if (k.status !== 200) throw new Error(`the brain answered ${String(k.status)} to the key: ${replyError(k)}`);
  return kp;
}
async function readPeerLinks(target: BrainTarget, kp: Peer.KeyPair): Promise<{ device: string; link: string }[]> {
  const r = await brainRequest('GET', `/api/peer/links?key=${Peer.keyId(kp.pub)}`, null, { target, timeout: 15000 });
  const links = asObj(r.json)?.['links'];
  if (r.status !== 200 || !Array.isArray(links)) throw new Error(`the brain answered ${String(r.status)}`);
  const self = deviceIdentity()?.device ?? '';
  const list: { device: string; link: string }[] = [];
  for (const x of links) {
    const o = asObj(x);
    const device = asText(o?.['device']);
    const link = Peer.open(kp, asText(o?.['blob']));
    if (device && device !== self && link !== null && Peer.parseLink(link)) list.push({ device, link });
  }
  return list;
}
const newOnce = Once.createOnce<unknown>({ ttlMs: 10 * 60_000, max: 200 });
const queueOnce = Once.createOnce<unknown>({ ttlMs: 10 * 60_000, max: 200 });
const syncPeers = Peer.oneAtATime(syncPeersOnce);
async function syncPeersOnce(): Promise<void> {
  const now = Date.now();
  const devTarget = deviceTarget();
  if (!devTarget || env('CC_PANEL_NO_BRAIN')) {
    peerSet.sync([]);
    peerFetch.synced = true;
    return;
  }
  if (now < peerFetch.skipUntil) return;
  try {
    const k = await brainRequest('GET', '/api/peer/keys', null, { target: devTarget, timeout: 15000 });
    if (Leave.refusedByBrain(k.status, k.json)) {
      if (deviceTarget()?.token === devTarget.token) removedHere(devTarget.url.host);
      return;
    }
    if (k.status === 404) {
      peerFetch.skipUntil = now + 10 * 60_000;
      peerFetch.known = true;
      peerFetch.synced = true;
      peerSet.sync([]);
      peerNote(`the brain at ${devTarget.url.host} has no peer API (an older brain)`);
      return;
    }
    const kj = asObj(k.json);
    const keys = kj?.['keys'];
    if (k.status !== 200 || !Array.isArray(keys)) throw new Error(`the brain answered ${String(k.status)}`);
    const wasKnown = peerFetch.known;
    peerFetch.mesh = kj?.['mesh'] === true;
    peerFetch.known = true;
    if (!wasKnown) syncRemote();
    const plan = Peer.peerPlan({ mesh: peerFetch.mesh, device: true });
    const self = deviceIdentity()?.device ?? '';
    const before = Peer.roundResult({
      prev: [],
      read: null,
      keys: keys as Peer.KeyRow[],
      self,
      ownId: Peer.keyId(Peer.loadKeyPair(INST.home).pub),
      postedKey: peerFetch.postedKey,
    });
    if (before.foreign.length > 0)
      peerNote(
        `another Thoth server posts a peer key as '${self}' (key ${before.foreign.join(', ')}); it replaces this computer's key: stop it or give it its own state folder`,
      );
    const kp = plan.read ? await postPeerKey(devTarget) : Peer.loadKeyPair(INST.home);
    if (plan.read) peerFetch.postedKey = Peer.keyId(kp.pub);
    const own = Peer.keyId(kp.pub);
    if (plan.publish) await publishPeerLink(devTarget, keys as { id?: unknown; key?: unknown }[], own, now);
    if (plan.read) {
      const list = await readPeerLinks(devTarget, kp);
      if (deviceTarget()?.token !== devTarget.token) return;
      const next = Peer.roundResult({
        prev: peerSet.links(),
        read: list,
        keys: keys as Peer.KeyRow[],
        self,
        ownId: own,
        postedKey: peerFetch.postedKey,
      });
      const nextList = next.list ?? list;
      peerSet.sync(nextList);
      peerNote(
        `${String(nextList.length)} other computer(s)` +
          (next.kept.length > 0 ? ` (the brain had no new link of ${next.kept.join(', ')}: the last one stays)` : ''),
      );
    } else {
      peerSet.sync([]);
      peerNote(`link published (an older brain: this computer does not read links)`);
    }
    peerFetch.synced = true;
  } catch (e) {
    peerNote(`cannot sync with the brain: ${errMsg(e)}`);
  }
}
const PEER_EVERY = Number(env('CC_PANEL_PEER_EVERY_MS')) || 60_000;
setInterval(() => {
  void syncPeers();
}, PEER_EVERY).unref();
setTimeout(() => {
  void syncPeers();
}, 2500).unref();
setTimeout(() => {
  const log = (line: string): void => {
    console.log('brain: ' + line);
  };
  Setup.dropShadowedDeviceFile(INST.home, AGENT_DEVICE_FILE, log);
  Setup.dropOldBrainFile(INST.home, AGENT_DEVICE_FILE, log);
}, 1000).unref();

async function peerAction(name: string, args: Json): Promise<{ status: number; json: unknown }> {
  const d = Peer.decideAction(name, args);
  if (!d.forward) return { status: d.status, json: { error: d.error } };
  return forwardToPeer(d);
}
async function forwardToPeer(d: {
  device: string;
  path: string;
  body: Record<string, unknown>;
}): Promise<{ status: number; json: unknown }> {
  const p = peerSet.get(d.device);
  if (!p) return { status: 400, json: { error: `${d.device} is not one of your other computers` } };
  try {
    const r = await p.request('POST', d.path, d.body);
    p.pollNow();
    let json: unknown;
    try {
      json = JSON.parse(r.body.toString() || '{}');
    } catch {
      json = { error: `${d.device} answered ${String(r.status)}` };
    }
    const older = SelfUpdate.olderHelperError(d.device, r.status, json);
    if (older !== null) return { status: 400, json: { error: older } };
    return { status: Peer.replyStatus(r.status), json };
  } catch (e) {
    return { status: 502, json: { error: `${d.device} does not answer: ${errMsg(e)}` } };
  }
}
async function peerRead(url: URL, res: http.ServerResponse, mustScope = false): Promise<void> {
  const rid = Peer.parseRemoteId(url.searchParams.get('win'));
  const p = rid ? peerSet.get(rid.device) : undefined;
  if (!rid || !p || rid.id.startsWith('p-')) {
    sendJson(res, 404, { error: 'No such session' });
    return;
  }
  const pathQ = Peer.readPath(url.pathname, url.searchParams, rid.id);
  if (pathQ === null) {
    sendJson(res, 403, { error: `This file is on ${rid.device}` });
    return;
  }
  try {
    const r = await p.request('GET', pathQ);
    if (mustScope && !PeerMux.scopedReply(r.status, r.body)) {
      sendJson(res, 403, { error: `Update Thoth on ${rid.device} to see its changes on the phone` });
      return;
    }
    res.writeHead(Peer.readStatus(r.status), Peer.readHeaders(r.type));
    res.end(r.body);
  } catch (e) {
    sendJson(res, 502, { error: `${rid.device} does not answer: ${errMsg(e)}` });
  }
}

function peersView(): {
  device: string;
  online: boolean;
  update: string;
  error: string;
  progress: string;
  commit: string;
  transport: string;
  tidy: boolean;
}[] {
  return peerSet
    .views()
    .map((v) => ({
      device: v.device,
      online: v.online,
      transport: v.transport ?? '',
      ...UpdateJobs.peerStatus(OWN_BUILD, v.build ?? null, updateJobs.get(v.device), v.update ?? null, v.online),
      commit: (v.build?.commit ?? '').slice(0, 12),
      tidy: PeerTidy.canTidy(v),
    }))
    .toSorted((a, b) => a.device.localeCompare(b.device));
}

function startRemoteNew(body: Body, helperRemote = ''): { id: string; requestId: string; name: string } {
  const device = asText(body['device']);
  const p = peerSet.get(device);
  if (!p) throw new Error(`${device} is not one of your other computers`);
  const agent = asText(body['agent']) || Agents.defaultProvider().id;
  if (!Agents.isAgent(agent)) throw new Error('Unknown agent');
  const folder = asText(body['folder']);
  if (folder && !isDir(folder)) throw new Error('Folder not found');
  const given = asText(body['requestId']);
  const requestId = RemoteNew.REQUEST_ID.test(given) ? given : RemoteNew.newRequestId();
  const id = Peer.remoteId(device, RemoteNew.rowId(requestId));
  const known = newJobDevice.get(requestId);
  if (known !== undefined && known !== device) throw new Error('This request id was used for another computer');
  const text = asText(body['text']).trim();
  const name = (asText(body['name']) || taskName('', text || path.basename(folder) || 'task')).slice(0, 30);
  newJobDevice.set(requestId, device);
  newJobs.start(requestId, { name, agent }, async (signal) => {
    const src = helperRemote ? RemoteNew.helperSource(helperRemote) : await RemoteNew.remoteSource(folder, signal);
    if (src && src.root !== '') {
      Fetch.saveSource(SOURCES_FILE, requestId, src.root);
      noSource.delete(requestId);
    }
    const ids = Array.isArray(body['context_from']) ? body['context_from'].map(asText) : [];
    const sources = [...new Set(ids)]
      .map((x) => snapshot.sessions.find((y) => y.id === x))
      .filter((x): x is Session => x !== undefined)
      .slice(0, 3);
    const { message } = await withBackground(text, sources);
    signal.throwIfAborted();
    const bundle =
      !src || src.remote
        ? ''
        : (
            await RemoteNew.snapshotBundle(
              src.root,
              crypto.randomBytes(6).toString('hex'),
              path.join(INST.home, 'tmp'),
              signal,
            )
          ).toString('base64');
    signal.throwIfAborted();
    const req = RemoteNew.peerNewBody({ requestId, name, agent, text: message, from: thisComputer(), src, bundle });
    let r: Peer.Reply;
    try {
      r = await p.request('POST', '/api/peerNew', req);
    } catch (e) {
      throw new Error(`${device} does not answer: ${errMsg(e)}`, { cause: e });
    }
    let j: Json = {};
    try {
      j = asObj(JSON.parse(r.body.toString())) ?? {};
    } catch {}
    if (r.status !== 200)
      throw new Error(
        SelfUpdate.olderHelperError(device, r.status, j) ??
          `${device}: ${asText(j['error']) || `answered ${String(r.status)}`}`,
      );
    if (signal.aborted) void p.request('POST', '/api/peerCancel', { requestId }).catch(() => undefined);
    p.pollNow();
    return '';
  });
  return { id, requestId, name };
}

function cancelRemoteNew(id: string): boolean {
  const rid = Peer.parseRemoteId(id);
  const requestId = rid ? RemoteNew.requestOfRow(rid.id) : '';
  if (!requestId || newJobDevice.get(requestId) !== rid?.device) return false;
  const seen = newJobSeen.has(requestId);
  newJobSeen.add(requestId);
  const cancelled = newJobs.get(requestId) !== undefined && newJobs.cancel(requestId);
  if (RemoteNew.closedHere({ cancelled, seen })) return true;
  savePendingNew();
  broadcast();
  return false;
}

function fromOwnComputer(req: http.IncomingMessage): boolean {
  return PeerMux.fromOwnComputer({
    viaRemote: viaRemote.has(req),
    header: req.headers[Peer.PEER_HEADER],
    secret: RemoteNew.loadSecret(INST.home),
  });
}

async function handlePeerNew(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (!fromOwnComputer(req)) {
    req.resume();
    sendJson(res, 403, { error: 'Only one of your own computers can start a session on this computer' });
    return;
  }
  let body: Body;
  try {
    body = await readBody(req, RemoteNew.MAX_BODY);
  } catch {
    sendJson(res, 413, { error: 'Request too large' });
    return;
  }
  try {
    const r = RemoteNew.parseRequest(body);
    requireAgent(r.agent);
    const from = asText(body['from']).slice(0, 60);
    const { job, fresh } = newJobs.start(r.requestId, { name: r.name, agent: r.agent }, async (signal) => {
      await poll();
      signal.throwIfAborted();
      const projects = Heartbeat.findProjects(HOME, [...new Set(snapshot.sessions.map((x) => x.folder))]);
      const workRoot = path.join(INST.home, 'remote-work');
      const p = await RemoteNew.prepare({ workRoot, projects, req: r, signal });
      const trust = Agents.provider(r.agent).trustFolder;
      if (trust)
        try {
          trust({ folder: p.start, workRoot });
        } catch (e) {
          console.log(`remote new: ${p.start} not marked trusted: ${errMsg(e)}`);
        }
      const id = await createWindow({
        name: (r.name || path.basename(p.folder)).slice(0, 30),
        folder: p.start,
        sid: '',
        run: true,
        agent: r.agent,
      });
      console.log(`remote new: ${id} in ${p.start} (${p.from}, ${p.branch})`);
      RemoteNew.saveRequest(REQUESTS_FILE, id, r.requestId, p.start);
      const message = RemoteNew.sessionMessage(p, r, from);
      if (message)
        void poll()
          .then(() => deliver(id, message, null))
          .catch((e: unknown) => {
            console.log(`remote new: ${id}: the request was not delivered: ${errMsg(e)}`);
          });
      return id;
    });
    sendJson(res, 200, { requestId: job.requestId, state: job.state, error: job.error, fresh });
  } catch (e) {
    sendJson(res, 400, errorReply(e));
  }
}

async function handlePeerCancel(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (!fromOwnComputer(req)) {
    req.resume();
    sendJson(res, 403, { error: 'Only one of your own computers can do this' });
    return;
  }
  try {
    const body = await readBody(req, 4096);
    const cancelled = newJobs.cancel(asText(body['requestId']));
    sendJson(res, 200, { cancelled });
  } catch {
    sendJson(res, 400, { error: 'Bad request' });
  }
}

function fetchAction(name: string, args: Json, req: http.IncomingMessage): Json {
  const session = asText(args['id']);
  Fetch.mayFetch({ fromThisMac: fromThisMac(req), viaRemote: viaRemote.has(req), session });
  if (name === 'fetchCancel') {
    const f = fetchJobs.latest(session);
    return { cancelled: f ? fetchJobs.cancel(f.fetchId) : false };
  }
  const rid = Peer.parseRemoteId(session);
  if (!rid || !peerSet.get(rid.device))
    throw new Error(`${rid?.device ?? 'This computer'} is not one of your other computers`);
  sessionLinks ??= Fetch.loadLinks(LINKS_FILE);
  const row = helperRows().find((r) => r.id === session);
  if (!row || !Fetch.startedHere(sessionLinks, row))
    throw new Error('Only the computer that started this session can fetch its result');
  const given = asText(args['fetchId']);
  const fetchId = Fetch.FETCH_ID.test(given) ? given : Fetch.newFetchId();
  const { job } = fetchJobs.start(fetchId, session, (signal, step) =>
    fetchWork(rid.device, rid.id, fetchId, signal, step),
  );
  return { fetchId: job.fetchId, state: job.state };
}

async function fetchWork(
  device: string,
  win: string,
  fetchId: string,
  signal: AbortSignal,
  step: (text: string) => void,
): Promise<Fetch.FetchResult> {
  const p = peerSet.get(device);
  if (!p) throw new Error(`${device} is not one of your other computers`);
  const ask = async (method: string, apiPath: string, body?: unknown): Promise<Json> => {
    let r: Peer.Reply;
    try {
      r = await p.request(method, apiPath, body);
    } catch (e) {
      throw new Error(`${device} does not answer: ${errMsg(e)}`, { cause: e });
    }
    signal.throwIfAborted();
    let j: Json = {};
    try {
      j = asObj(JSON.parse(r.body.toString())) ?? {};
    } catch {}
    if (r.status !== 200)
      throw new Error(
        SelfUpdate.olderHelperError(device, r.status, j) ??
          `${device}: ${asText(j['error']) || `answered ${String(r.status)}`}`,
      );
    return j;
  };
  step(`Reading the session on ${device}`);
  const info = await ask('POST', '/api/peerFetchInfo', { win });
  const roots = (Array.isArray(info['roots']) ? info['roots'] : []).map(Fetch.checkSha).filter(Boolean).slice(0, 5);
  if (!Fetch.checkSha(info['head'])) throw new Error(`${device} named no valid commit`);
  const remote = asText(info['remote']);
  step('Finding the project on this Mac');
  const row = p.view().sessions.find((x) => x.id === win);
  sessionLinks ??= Fetch.loadLinks(LINKS_FILE);
  const prefer = row
    ? Fetch.sourceOf(Fetch.loadSources(SOURCES_FILE), sessionLinks, {
        id: Peer.remoteId(device, win),
        folder: row['folder'],
        request: row['request'],
      })
    : '';
  const folders = [...snapshot.sessions.map((x) => x.folder), ...recentFolders().map((x) => x.folder)];
  const projects = Heartbeat.findProjects(HOME, [...new Set(folders)]);
  const repo = await Fetch.pickRepo(projects, { remote, roots }, signal, prefer);
  if (repo === null)
    throw new Error(
      remote
        ? `No project on this Mac has the git remote ${remote}`
        : 'No project on this Mac shares history with the helper session',
    );
  const name = asText(p.view().sessions.find((x) => x.id === win)?.['name']);
  const branch = Fetch.branchName(device, name, win);
  let head = asText(info['head']),
    dirty = Number(info['dirty']) || 0,
    file = '',
    ref = '',
    asked = false;
  const here = await RemoteNew.git(['cat-file', '-e', `${head}^{commit}`], { cwd: repo, signal }).then(
    () => true,
    () => false,
  );
  try {
    if (!here) {
      step(`Making a git bundle on ${device}`);
      asked = true;
      await ask('POST', '/api/peerFetch', { fetchId, win, have: await Fetch.haves(repo, signal) });
      let s: Json;
      for (;;) {
        s = await ask('GET', `/api/peerFetch?fetchId=${fetchId}`);
        const state = asText(s['state']);
        if (state === 'ready') break;
        if (state === 'failed') throw new Error(`${device}: ${asText(s['error'])}`);
        if (state !== 'making') throw new Error(`${device} lost the fetch (did it restart?): fetch again`);
        await Fetch.pause(1000, signal);
      }
      head = Fetch.checkSha(s['head']);
      dirty = Number(s['dirty']) || 0;
      ref = asText(s['ref']);
      if (!head || (ref !== '' && !Fetch.validRef(ref))) throw new Error(`${device} sent a bad commit or ref`);
      if (ref) {
        step(`Copying the bundle from ${device} (${String(Math.max(1, Math.round(Number(s['size']) / 1024)))} KB)`);
        let r: Peer.Reply;
        try {
          r = await p.request('GET', `/api/peerFetchData?fetchId=${fetchId}`);
        } catch (e) {
          throw new Error(`${device} does not answer: ${errMsg(e)}`, { cause: e });
        }
        signal.throwIfAborted();
        if (r.status !== 200) throw new Error(`${device} did not send the bundle (${String(r.status)})`);
        if (r.body.length > Fetch.MAX_BUNDLE) throw new Error('The bundle is too large');
        const dir = path.join(INST.home, 'tmp');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        file = path.join(dir, `fetch-${fetchId}.bundle`);
        fs.writeFileSync(file, r.body, { mode: 0o600 });
      }
    }
    step(`Adding the branch ${branch}`);
    const a = await Fetch.applyResult({
      repo,
      file,
      ref,
      head,
      branch,
      id: fetchId,
      message: `thoth: fetch result from ${device}`,
      signal,
    });
    console.log(`fetch result: ${device} ${win} -> ${repo} ${a.branch} ${a.commit.slice(0, 12)} (${a.how})`);
    return { ...a, repo, dirty };
  } finally {
    if (file) fs.rmSync(file, { force: true });
    if (asked) void p.request('POST', '/api/peerFetchDone', { fetchId }).catch(() => undefined);
  }
}

async function handlePeerFetch(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  if (!fromOwnComputer(req)) {
    req.resume();
    sendJson(res, 403, { error: 'Only one of your own computers can do this' });
    return;
  }
  const folderOf = (win: string): string => {
    const s = snapshot.sessions.find((x) => x.id === win);
    if (!s || !isDir(s.folder)) throw new Error('No such session');
    return s.folder;
  };
  try {
    const route = `${req.method ?? 'GET'} ${url.pathname}`;
    if (route === 'POST /api/peerFetchInfo') {
      const body = await readBody(req, 4096);
      sendJson(res, 200, { ...(await Fetch.repoInfo(folderOf(Fetch.parseWin(body['win'])))) });
      return;
    }
    if (route === 'POST /api/peerFetch') {
      const r = Fetch.parseFetchRequest(await readBody(req, 64 * 1024));
      const folder = folderOf(r.win);
      const file = path.join(INST.home, 'tmp', `result-${r.fetchId}.bundle`);
      const job = makeJobs.start(r.fetchId, file, (signal) => Fetch.makeBundle({ folder, have: r.have, file, signal }));
      sendJson(res, 200, Fetch.makeView(job));
      return;
    }
    const fetchId = url.searchParams.get('fetchId') ?? '';
    if (route === 'GET /api/peerFetch') {
      sendJson(res, 200, Fetch.makeView(makeJobs.get(fetchId)));
      return;
    }
    if (route === 'GET /api/peerFetchData') {
      const job = makeJobs.get(fetchId);
      if (job?.state !== 'ready' || (job.made?.ref ?? '') === '' || !fs.existsSync(job.file)) {
        sendJson(res, 404, { error: 'No bundle for this fetch' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(fs.statSync(job.file).size),
      });
      fs.createReadStream(job.file).pipe(res);
      return;
    }
    if (route === 'POST /api/peerFetchDone') {
      const body = await readBody(req, 4096);
      sendJson(res, 200, { done: makeJobs.done(asText(body['fetchId'])) });
      return;
    }
    sendJson(res, 404, { error: 'Unknown path' });
  } catch (e) {
    sendJson(res, 400, errorReply(e));
  }
}

function updateAction(args: Json, req: http.IncomingMessage): Json {
  updateAllowed(req);
  const device = asText(args['device']);
  const job = startUpdate(device, asText(args['updateId']));
  return { updateId: job.updateId, state: job.state };
}

function updateAllAction(req: http.IncomingMessage): Json {
  updateAllowed(req);
  const devices = UpdateJobs.outdated(peersView());
  for (const d of devices) startUpdate(d, '');
  return { devices };
}

function updateAllowed(req: http.IncomingMessage): void {
  if (!fromThisMac(req) || viaRemote.has(req)) throw new Error('Only this computer itself can update another computer');
  if (!OWN_BUILD.commit) throw new Error('This computer does not know its own Thoth build, so it cannot update others');
}

function startUpdate(device: string, given: string): UpdateJobs.Job {
  const p = peerSet.get(device);
  if (!p) throw new Error(`${device || 'This computer'} is not one of your other computers`);
  const view = p.view();
  if (view.build?.commit === OWN_BUILD.commit && !SelfUpdate.appFailed(OWN_BUILD, view.build, view.update ?? null))
    throw new Error(`${device} already runs this Thoth`);
  if (
    view.build &&
    view.build.commit !== '' &&
    view.build.commit !== OWN_BUILD.commit &&
    !SelfUpdate.behind(OWN_BUILD, view.build)
  )
    throw new Error(`${device} runs a newer Thoth than this computer: update this computer first`);
  const updateId = SelfUpdate.UPDATE_ID.test(given) ? given : SelfUpdate.newUpdateId();
  return updateJobs.start(device, updateId, OWN_BUILD.commit, view.online);
}

async function sendUpdate(device: string, updateId: string): Promise<UpdateJobs.Sent> {
  const p = peerSet.get(device);
  if (!p) throw new Error(`${device} is not one of your other computers`);
  const dir = path.join(INST.home, 'tmp');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `update-${updateId}.tgz`);
  try {
    const sha256 = await SelfUpdate.makeBundle(ROOT, file, OWN_BUILD.commit);
    const bundle = fs.readFileSync(file);
    if (bundle.length > SelfUpdate.MAX_BUNDLE) throw new Error('The update bundle is too large');
    const body = {
      updateId,
      commit: OWN_BUILD.commit,
      time: OWN_BUILD.time,
      sha256,
      bundle: bundle.toString('base64'),
    };
    let r: Peer.Reply;
    try {
      r = await p.request('POST', '/api/peerUpdate', body);
    } catch (e) {
      throw new Error(`${device} does not answer: ${errMsg(e)}`, { cause: e });
    }
    let j: Json = {};
    try {
      j = asObj(JSON.parse(r.body.toString())) ?? {};
    } catch {}
    if (r.status !== 200) {
      if (SelfUpdate.olderHelperError(device, r.status, j) !== null)
        throw new Error(
          `${device} runs a Thoth from before remote updates: install the new version on it by hand once`,
        );
      const err = asText(j['error']);
      if (UpdateJobs.isBusyReply(err)) {
        console.log(`update: ${device} runs another update; this one waits for it`);
        p.pollNow();
        return 'queued';
      }
      throw new Error(`${device}: ${err || `answered ${String(r.status)}`}`);
    }
    console.log(`update: ${device} has ${OWN_BUILD.commit.slice(0, 12)} (${String(bundle.length)} bytes), installing`);
    p.pollNow();
    return 'installing';
  } finally {
    fs.rmSync(file, { force: true });
  }
}

function startAppBuild(s: SelfUpdate.Status, why: string): void {
  console.log(`update ${s.id}: building the Mac app (${why})`);
  AppBuild.startBuild({
    root: ROOT,
    app: AppBuild.DEFAULT_APP,
    home: INST.home,
    onEnd: (error) => {
      const after = SelfUpdate.settleBuildEnd(SelfUpdate.readStatus(INST.home), s.id, error);
      if (!after) return;
      SelfUpdate.writeStatus(INST.home, after);
      console.log(
        `update ${s.id}: ${error ? `the Mac app failed: ${error}` : 'the Mac app is built (and relaunched if it ran)'}`,
      );
      updateCache.reset();
      broadcast();
    },
  });
}

const helperUpdate = { running: '' };
async function handlePeerUpdate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (!fromOwnComputer(req)) {
    req.resume();
    sendJson(res, 403, { error: 'Only one of your own computers can update this computer' });
    return;
  }
  let body: Body;
  try {
    body = await readBody(req, SelfUpdate.MAX_BODY);
  } catch {
    sendJson(res, 413, { error: 'Request too large' });
    return;
  }
  let taken = '';
  try {
    const why = SelfUpdate.cannotUpdate(ROOT);
    if (why) throw new Error(why);
    const r = SelfUpdate.parseRequest(body);
    const now = SelfUpdate.readStatus(INST.home);
    if (now?.id === r.updateId) {
      sendJson(res, 200, { updateId: r.updateId, state: now.state });
      return;
    }
    const run = helperUpdate.running;
    const busy = SelfUpdate.busyError(run, now);
    if (busy) throw new Error(busy);
    helperUpdate.running = r.updateId;
    taken = r.updateId;
    const dir = path.join(INST.home, 'tmp');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `update-${r.updateId}.tgz`);
    fs.writeFileSync(file, r.bundle, { mode: 0o600 });
    const tar = (args: string[]): Promise<string[]> =>
      new Promise((resolve) => {
        execFile(
          SelfUpdate.tarProgram(),
          [...args, file],
          { maxBuffer: 16 * 1024 * 1024, windowsHide: true },
          (e, out) => {
            resolve(e ? [] : out.split(/\r?\n/).filter(Boolean));
          },
        );
      });
    const bad = SelfUpdate.checkList(await tar(['-tzf']), await tar(['-tvzf']));
    if (bad) {
      fs.rmSync(file, { force: true });
      throw new Error(bad);
    }
    SelfUpdate.writeStatus(INST.home, { id: r.updateId, state: 'installing', error: '', commit: r.commit });
    updateCache.reset();
    SelfUpdate.startInstall({
      root: ROOT,
      bundle: file,
      home: INST.home,
      updateId: r.updateId,
      commit: r.commit,
      time: r.time,
      label: SelfUpdate.serviceLabel(process.env),
      node: process.execPath,
      serverPid: process.pid,
    });
    taken = '';
    console.log(
      `update ${r.updateId}: installing ${r.commit.slice(0, 12)} from the main panel${isWsl() ? ' (WSL)' : ''}`,
    );
    broadcast();
    sendJson(res, 200, { updateId: r.updateId, state: 'installing' });
  } catch (e) {
    if (taken !== '' && helperUpdate.running === taken) helperUpdate.running = '';
    sendJson(res, 400, errorReply(e));
  }
}

const DEVICE_PORT = Number(env('CC_PANEL_DEVICE_PORT') || 7870);
const devListen = new Map<string, http.Server>();
const joinFails: number[] = [];
const proveHits: number[] = [];
function deviceListenAddresses(): string[] {
  const test = env('CC_PANEL_DEVICE_TEST_HOST');
  return test ? [test] : Devices.deviceAddresses(os.networkInterfaces());
}
function hubAddresses(): string[] {
  return deviceListenAddresses().map((a) => `${a}:${String(DEVICE_PORT)}`);
}
function readBody(req: http.IncomingMessage, max: number): Promise<Body> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(asObj(JSON.parse(Buffer.concat(chunks).toString() || '{}')) ?? {});
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}
function forgetOld(list: number[], now: number): void {
  while (list.length && (list[0] ?? now) < now - 60_000) list.shift();
}
const DEVICE_FILES: Record<string, string> = {
  '/join.sh': 'device/join.sh',
  '/join.ps1': 'device/join.ps1',
  '/device/collector.py': 'brain/collector.py',
  '/device/device_agent.py': 'device/device_agent.py',
};
interface Ingest {
  error?: string;
  sessions?: number;
  updated?: unknown;
  dialogue?: unknown;
}
async function deviceRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = requestUrl(req.url, 'http://x');
  if (url === null) {
    answerFailure(res, 400);
    return;
  }
  const served = DEVICE_FILES[url.pathname];
  if (req.method === 'GET' && served !== undefined) {
    let body = fs.readFileSync(path.join(ROOT, served), 'utf8');
    if (url.pathname.startsWith('/join.')) body = body.replace('__HUB__', `http://${String(req.headers.host)}`);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/join') {
    const now = Date.now();
    forgetOld(joinFails, now);
    if (joinFails.length >= 10) {
      sendJson(res, 429, { error: 'Too many wrong codes; wait a minute' });
      return;
    }
    let b: Body;
    try {
      b = await readBody(req, 10_000);
    } catch (e) {
      sendJson(res, 400, { error: errMsg(e) });
      return;
    }
    const s = setupState();
    const r = Devices.redeem(s, b['code'], b['host']);
    if (!r) {
      joinFails.push(now);
      sendJson(res, 403, { error: 'The code is wrong, used or expired. Make a new one on the setup page' });
      return;
    }
    Setup.save(INST.home, s);
    console.log(`device joined: ${r.device}`);
    sendJson(res, 200, { ...r, addresses: hubAddresses() });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/hub/prove') {
    const now = Date.now();
    forgetOld(proveHits, now);
    if (proveHits.length >= 600) {
      sendJson(res, 429, { error: 'Too many requests; wait a minute' });
      return;
    }
    proveHits.push(now);
    let b: Body;
    try {
      b = await readBody(req, 2_000);
    } catch (e) {
      sendJson(res, 400, { error: errMsg(e) });
      return;
    }
    const proof = Devices.prove(setupState(), asText(b['device']), b['nonce']);
    if (!has(proof)) {
      sendJson(res, 403, { error: 'refused: this device is unknown here' });
      return;
    }
    sendJson(res, 200, { proof, addresses: hubAddresses() });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/device/push') {
    const s = setupState();
    const d = Devices.byToken(s, Remote.requestToken(req));
    if (!d) {
      sendJson(res, 403, { error: 'refused: this device is revoked or unknown; pair again from the setup page' });
      return;
    }
    let b: Body;
    try {
      b = await readBody(req, 50_000_000);
    } catch (e) {
      sendJson(res, 400, { error: errMsg(e) });
      return;
    }
    const ingest = async (): Promise<Ingest | null> =>
      (await brainCall('POST', '/api/ingest', { device: d.name, doc: b['doc'] ?? {} }).catch((e: unknown) => ({
        error: errMsg(e),
      }))) as Ingest | null;
    let r = await ingest();
    if (r && /token/.test(r.error ?? '')) r = await ingest();
    if (!r || has(r.error)) {
      sendJson(res, 502, { error: `the brain did not accept the data: ${r?.error ?? 'no answer'}` });
      return;
    }
    const s2 = setupState();
    const d2 = s2.devices.find((x) => x.name === d.name);
    if (d2) {
      d2['sessions'] = r.sessions;
      d2['lastSeen'] = Date.now();
      Setup.save(INST.home, s2);
    }
    sendJson(res, 200, {
      ok: true,
      sessions: r.sessions,
      updated: r.updated,
      dialogue: truthy(r.dialogue),
      addresses: hubAddresses(),
    });
    return;
  }
  sendJson(res, 404, { error: 'not found' });
}
function syncDeviceListener(): void {
  const st = setupState();
  const want = st.devices.some((d) => d.self !== true) && st.brain !== Setup.CLOUD ? deviceListenAddresses() : [];
  for (const [ip, srv] of devListen)
    if (!want.includes(ip)) {
      srv.close();
      devListen.delete(ip);
    }
  for (const ip of want) {
    if (devListen.has(ip)) continue;
    const srv = http.createServer((req, res) => {
      deviceRequest(req, res).catch((e: unknown) => {
        console.log(`device request failed: ${requestPath(req)}: ${errMsg(e)}`);
        answerFailure(res, 500);
      });
    });
    srv.on('error', (e) => {
      console.log(`device listener ${ip}:${String(DEVICE_PORT)}: ${e.message}`);
      devListen.delete(ip);
    });
    srv.listen(DEVICE_PORT, ip, () => {
      console.log(`device listener on ${ip}:${String(DEVICE_PORT)} (join + push only)`);
    });
    devListen.set(ip, srv);
  }
}
syncDeviceListener();
setInterval(syncDeviceListener, 30000);
