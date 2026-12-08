import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { agentFile, cloudBrain, identityAt, pickIdentity, readJson, type Device, type DeviceConf } from './devices.ts';
import * as Firewall from './firewall.ts';
import { PANEL_INSTALL } from './setup_prompt.ts';
import { keepAside } from './keep_aside.ts';
import { pyArgs, python, whereOnPath } from './python.ts';
import { ne, truthy } from './truthy.ts';
import * as WinTasks from './win_tasks.ts';
import { isWsl } from './wsl.ts';
import * as WslHost from './wsl_host.ts';

export const INSTALL_AGAIN = `curl -fsSL ${PANEL_INSTALL} | bash`;

const NAME = /^[a-z\d][a-z\d-]{0,30}$/;
export const CLOUD = ':cloud';
const OSES = new Set(['macos', 'linux', 'windows']);

export interface SetupState {
  version: number;
  done: boolean;
  step: number;
  brain: string;
  keepOn: boolean;
  devices: Device[];
  cloud?: { host: string; connectedAt: number };
  [key: string]: unknown;
}

export function thisOs(): 'macos' | 'windows' | 'linux' {
  if (process.platform === 'darwin') return 'macos';
  return process.platform === 'win32' ? 'windows' : 'linux';
}
export function thisSystem(wsl: boolean = isWsl()): string {
  return WslHost.systemOs(process.platform, wsl);
}
export function hostName(): string {
  return (
    ((os.hostname().split('.')[0] ?? '') || 'this-computer')
      .toLowerCase()
      .replaceAll(/[^a-z\d-]/g, '-')
      .slice(0, 31) || 'this-computer'
  );
}

export function defaultState(): SetupState {
  return {
    version: 1,
    done: false,
    step: 1,
    brain: '',
    keepOn: false,
    devices: [{ name: hostName(), os: thisOs(), self: true }],
  };
}

function file(home: string): string {
  return path.join(home, 'setup.json');
}

export function load(home: string): SetupState {
  let text: string;
  try {
    text = fs.readFileSync(file(home), 'utf8');
  } catch {
    return defaultState();
  }
  try {
    const s = JSON.parse(text) as Partial<SetupState> | null;
    if (s?.version === 1 && Array.isArray(s.devices)) return s as SetupState;
  } catch {}
  keepAside(file(home), 'unreadable');
  return defaultState();
}

export const lanListeners = (s: SetupState): boolean => s['lan'] !== false;

export function migrateRole(s: SetupState): boolean {
  if (s['role'] !== 'helper' || typeof s['lan'] === 'boolean') return false;
  s['lan'] = false;
  return true;
}

export function meshNetworkOnce(s: SetupState, remoteWasOn: boolean): { turnOn: boolean; changed: boolean } {
  if (s['peerNet'] === true) return { turnOn: false, changed: false };
  s['peerNet'] = true;
  if (!remoteWasOn && typeof s['lan'] !== 'boolean') {
    s['lan'] = false;
    s['lanAuto'] = true;
  }
  return { turnOn: true, changed: true };
}

export const formerHelper = (s: SetupState): boolean => s['lan'] === false && s['lanAuto'] !== true;

export function relayNow(
  o: { known: boolean; mesh: boolean; joined: boolean; remoteOn: boolean },
  s: SetupState,
): { turnOn: boolean; changed: boolean } {
  if (!o.joined || !o.known) return { turnOn: false, changed: false };
  if (!o.mesh) return { turnOn: formerHelper(s), changed: false };
  return meshNetworkOnce(s, o.remoteOn);
}

export function phonePaired(s: SetupState): boolean {
  if (s['lanAuto'] !== true) return false;
  delete s['lan'];
  delete s['lanAuto'];
  return true;
}

export function save<S>(home: string, s: S): S {
  fs.mkdirSync(home, { recursive: true });
  const tmp = file(home) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
  fs.renameSync(tmp, file(home));
  return s;
}

interface DeviceInput {
  name?: unknown;
  os?: unknown;
}

const textOf = (v: unknown): string => (truthy(v) ? String(v) : '');

export function setDevices(s: SetupState, list: unknown): SetupState {
  if (!Array.isArray(list)) throw new Error('Send a list of devices');
  const self = s.devices.find((d) => d.self === true);
  const out = [self] as Device[];
  for (const d of list as (DeviceInput | null)[]) {
    const name = textOf(d?.name).trim().toLowerCase();
    const dos = textOf(d?.os).toLowerCase();
    if (!NAME.test(name))
      throw new Error(
        `Device name "${d ? String(d.name) : String(d)}" is not allowed: use letters, digits and "-" (up to 31)`,
      );
    if (!OSES.has(dos)) throw new Error(`Choose macOS, Linux or Windows for "${name}"`);
    if (out.some((x) => x.name === name)) throw new Error(`Two devices are called "${name}"`);
    const old = s.devices.find((x) => x.name === name && x.self !== true) ?? {};
    out.push({ ...old, name, os: dos });
  }
  s.devices = out;
  if (s.brain && s.brain !== CLOUD && !out.some((d) => d.name === s.brain)) s.brain = '';
  s.step = Math.max(s.step, 2);
  return s;
}

export function setStep(s: SetupState, step: unknown): SetupState {
  const n = Number(step);
  if (!(n >= 1 && n <= 5)) throw new Error('Steps are 1 to 5');
  if (n === 4 && s.brain === CLOUD) throw new Error('A cloud brain is always on: there is no step 4');
  if (n >= 4 && !s.brain) throw new Error('Choose the brain device first (step 3)');
  if (n >= 5 && !s.keepOn) throw new Error('Confirm that the brain device stays on (step 4)');
  s.step = n;
  return s;
}

export function setBrain(s: SetupState, device: string): SetupState {
  const d = s.devices.find((x) => x.name === device);
  if (!d) throw new Error(`"${device}" is not one of your devices`);
  if (d.self !== true && d.connected !== true)
    throw new Error(`"${device}" is not connected yet. Connect it in step 2, or choose this device`);
  s.brain = d.name;
  s.keepOn = false;
  delete s.cloud;
  delete s['left'];
  s.step = 4;
  return s;
}

export function setCloud(s: SetupState, host: string): SetupState {
  s.brain = CLOUD;
  s.keepOn = true;
  s.cloud = { host, connectedAt: Date.now() };
  delete s['left'];
  if (!s.done) s.step = s.devices.some((d) => d.self !== true) ? 2 : 5;
  return s;
}

const LINK = /^ccbrain:\/\/([A-Za-z\d.-]+(?::\d{1,5})?)\/?#code=([A-Za-z\d -]{10,40})$/;
export function parseConnectLink(link: unknown): { host: string; url: string; code: string } | null {
  const m = LINK.exec(textOf(link).trim());
  if (!m) return null;
  const host = (m[1] ?? '').toLowerCase();
  return { host, url: `https://${host}`, code: (m[2] ?? '').trim().toUpperCase() };
}
export function joinLink(input: unknown, leftHub: string): { host: string; url: string; code: string } | null {
  const t = textOf(input).trim();
  const direct = parseConnectLink(t);
  if (direct) return direct;
  const code = /(?:^|\s)-{1,2}join\s+([A-Za-z\d][A-Za-z\d-]{8,40})(?:\s|$)/i.exec(t)?.[1];
  const hub = /(?:^|\s)-{1,2}hub\s+https?:\/\/([A-Za-z\d.-]+(?::\d{1,5})?)\/?(?:\s|$)/i.exec(t)?.[1];
  if (code !== undefined && hub !== undefined) return parseConnectLink(`ccbrain://${hub}/#code=${code}`);
  if (leftHub !== '' && /^[A-Za-z\d]{4}-?[A-Za-z\d]{4}-?[A-Za-z\d]{2}$/.test(t))
    return parseConnectLink(`ccbrain://${leftHub}/#code=${t}`);
  return null;
}

export function dropOldBrainFile(home: string, agent: string, log: (line: string) => void): boolean {
  const file = path.join(home, 'brain.json');
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file, { force: true });
  log(
    identityAt(home, agent) !== null
      ? 'brain.json deleted: this computer uses its own device token for the cloud brain (there is no owner token)'
      : 'brain.json deleted: its owner token works no more; join this computer to the cloud brain again (Setup)',
  );
  return true;
}
export function writeSecret(file: string, obj: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}
export function cloudStays(agent: string): string | null {
  return pickIdentity({ agent: readJson(agent) as DeviceConf | null }) !== null
    ? `This computer joined the cloud brain with the join command. Remove ${agent} first, then choose this computer again.`
    : null;
}
export function dropShadowedDeviceFile(home: string, agent: string, log: (line: string) => void): boolean {
  const ownFile = path.join(home, 'cloud-device.json');
  const own = readJson(ownFile) as DeviceConf | null;
  const id = identityAt(home, agent);
  if (id?.which !== 'agent' || own === null || typeof own.hub !== 'string' || own.hub !== id.conf.hub) return false;
  for (const f of ['cloud-device.json', 'cloud-device-collector-state.json'])
    fs.rmSync(path.join(home, f), { force: true });
  log(`${ownFile} deleted: this computer uses the device agent's file ${agent} for the same brain (${own.hub})`);
  return true;
}
export function forgetCloud(home: string, agent?: string): void {
  for (const f of ['cloud-device.json', 'cloud-device-collector-state.json', 'brain-approved.json'])
    fs.rmSync(path.join(home, f), { force: true });
  if (agent !== undefined) fs.rmSync(agent, { force: true });
}

export function rejoined(s: SetupState, hub: string, token = ''): boolean {
  const left = s['left'] as { token?: unknown } | undefined;
  if (left === undefined || hub === '') return false;
  if (token !== '' && left.token === tokenId(token)) return false;
  let host = hub;
  try {
    host = new URL(hub).host;
  } catch {}
  setCloud(s, host);
  return true;
}

export function leave(s: SetupState, hub: string, why: 'left' | 'removed', now = Date.now(), token = ''): SetupState {
  s.brain = '';
  s.keepOn = false;
  delete s.cloud;
  s['left'] = { hub, at: now, why, ...(token === '' ? {} : { token: tokenId(token) }) };
  return s;
}

const tokenId = (token: string): string => crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);

export function ackKeepOn(s: SetupState, ack: unknown): SetupState {
  if (!s.brain) throw new Error('Choose the brain device first (step 3)');
  s.keepOn = truthy(ack);
  if (s.keepOn) s.step = 5;
  return s;
}

export function finish(s: SetupState): SetupState {
  if (!s.brain) throw new Error('Choose the brain device first (step 3)');
  if (!s.keepOn) throw new Error('Confirm that the brain device stays on (step 4)');
  s.done = true;
  s.step = 5;
  return s;
}

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): string | null {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
      ...(env ? { env } : {}),
    }).trim();
  } catch {
    return null;
  }
}
export function which(cmd: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const fake = (env['CC_SETUP_FAKE_MISSING'] ?? '').split(',');
  if (fake.includes(cmd)) return null;
  const pathVar = env['PATH'] ?? '';
  if (process.platform === 'win32') {
    const first = whereOnPath(cmd, pathVar ? { ...process.env, PATH: pathVar } : process.env);
    if (ne(first)) return first;
    const exe = path.join(os.homedir(), '.local', 'bin', `${cmd}.exe`);
    return fs.existsSync(exe) ? exe : null;
  }
  const found = run('sh', ['-c', `command -v ${cmd}`], pathVar ? { ...process.env, PATH: pathVar } : undefined);
  if (ne(found)) return found;
  const local = path.join(os.homedir(), '.local/bin/claude');
  return cmd === 'claude' && fs.existsSync(local) ? local : null;
}

export function firewallBlocksNode(env: NodeJS.ProcessEnv = process.env): boolean | null {
  return Firewall.blocksNodeSync(env);
}

export interface Action {
  id: string;
  label: string;
  note?: string;
}

export interface Check {
  id: string;
  title: string;
  ok: boolean;
  cause: string;
  fix: string;
  optional?: boolean;
  actions?: Action[];
  steps?: string[];
}

export interface CheckOptions {
  env?: NodeJS.ProcessEnv;
  brainUp?: unknown;
  otherDevices?: boolean;
  cloudHost?: string;
  os?: 'macos' | 'windows' | 'linux';
  probe?: WinTasks.SetupProbe;
}

function codexCheck(o: string, env: NodeJS.ProcessEnv): Check {
  const codex = which('codex', env);
  const codexHome = (env['CODEX_HOME'] ?? '') || path.join(os.homedir(), '.codex');
  const codexAuth = ne(env['OPENAI_API_KEY']) || fs.existsSync(path.join(codexHome, 'auth.json'));
  let cause = '';
  let fix = '';
  if (!ne(codex)) {
    cause = 'Codex is not installed. The panel works without it; you need it only to start Codex sessions.';
    fix = 'Install it, then sign in once:   npm install -g @openai/codex   then run: codex login';
  } else if (!codexAuth) {
    cause = 'Codex is installed but not signed in, so Codex sessions cannot start.';
    fix = 'Sign in once by running:   codex login';
  }
  let actions: { actions?: Action[] } = {};
  if (o === 'macos' && !ne(codex))
    actions = { actions: [{ id: 'install-codex', label: 'Install Codex', note: 'opens Terminal with the command' }] };
  else if (o === 'macos' && !codexAuth)
    actions = {
      actions: [{ id: 'codex-login', label: 'Sign in to Codex', note: 'opens Terminal with the command' }],
    };
  return {
    id: 'codex',
    title: 'Codex (optional)',
    optional: true,
    ok: ne(codex) && codexAuth,
    cause,
    fix,
    ...actions,
  };
}

function ompCheck(o: string, env: NodeJS.ProcessEnv): Check {
  const omp = which('omp', env);
  const dir = (env['PI_CODING_AGENT_DIR'] ?? '') || path.join(os.homedir(), '.omp', 'agent');
  const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY'];
  const auth = keys.some((k) => ne(env[k])) || fs.existsSync(path.join(dir, 'agent.db'));
  let cause = '';
  let fix = '';
  if (!ne(omp)) {
    cause = 'oh-my-pi is not installed. The panel works without it; you need it only to start oh-my-pi sessions.';
    fix = 'Install it, then run omp once and sign in:   curl -fsSL https://omp.sh/install | sh';
  } else if (!auth) {
    cause = 'oh-my-pi is installed but not signed in, so oh-my-pi sessions cannot start.';
    fix = 'Run omp once and sign in to a provider.';
  }
  let actions: { actions?: Action[] } = {};
  if (o === 'macos' && !ne(omp))
    actions = { actions: [{ id: 'install-omp', label: 'Install oh-my-pi', note: 'opens Terminal with the command' }] };
  else if (o === 'macos' && !auth)
    actions = { actions: [{ id: 'omp-login', label: 'Sign in to oh-my-pi', note: 'opens Terminal with omp' }] };
  return {
    id: 'omp',
    title: 'oh-my-pi (optional)',
    optional: true,
    ok: ne(omp) && auth,
    cause,
    fix,
    ...actions,
  };
}

function agyCheck(o: string, env: NodeJS.ProcessEnv): Check {
  const agy = which('agy', env);
  const cause = ne(agy)
    ? ''
    : 'Antigravity is not installed. The panel works without it; you need it only to start Antigravity sessions.';
  const fix = ne(agy)
    ? ''
    : `Install it, then run agy once and sign in with Google:   ${
        o === 'macos'
          ? 'brew install --cask antigravity-cli'
          : 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
      }`;
  const actions: { actions?: Action[] } =
    o === 'macos' && !ne(agy)
      ? { actions: [{ id: 'install-agy', label: 'Install Antigravity', note: 'opens Terminal with the command' }] }
      : {};
  return { id: 'agy', title: 'Antigravity (optional)', optional: true, ok: ne(agy), cause, fix, ...actions };
}

function opencodeCheck(o: string, env: NodeJS.ProcessEnv): Check {
  const bin = which('opencode', env);
  const cause = ne(bin)
    ? ''
    : 'OpenCode is not installed. The panel works without it; you need it only to start OpenCode sessions.';
  const fix = ne(bin)
    ? ''
    : 'Install it, then run opencode auth login to add a model provider:   brew install sst/tap/opencode';
  const actions: { actions?: Action[] } =
    o === 'macos' && !ne(bin)
      ? { actions: [{ id: 'install-opencode', label: 'Install OpenCode', note: 'opens Terminal with the command' }] }
      : {};
  return { id: 'opencode', title: 'OpenCode (optional)', optional: true, ok: ne(bin), cause, fix, ...actions };
}

function firewallCheck(blocked: boolean): Check {
  return {
    id: 'firewall',
    title: 'Other computers can reach this one',
    ok: !blocked,
    cause: blocked ? "Your Mac's firewall stops your other computers from connecting to Thoth." : '',
    fix: blocked
      ? `System Settings → Network → Firewall → Options: set "node" to Allow incoming connections. Or run: sudo /usr/libexec/ApplicationFirewall/socketfilterfw --unblockapp ${process.execPath}`
      : '',
    ...(blocked
      ? {
          actions: [
            {
              id: 'firewall-allow',
              label: 'Allow other computers to connect',
              note: 'macOS asks for your Mac password once. That is all.',
            },
            { id: 'open-firewall', label: 'Open System Settings' },
          ],
          steps: [
            'In System Settings → Network, click Firewall, then Options…',
            'Find "node" in the list. If it is not there, click + and choose it: ' + process.execPath,
            'Set it to "Allow incoming connections", then click OK. This page checks again by itself.',
          ],
        }
      : {}),
  };
}

export function checks({
  env = process.env,
  brainUp = null,
  otherDevices = false,
  cloudHost = '',
  os: system,
  probe,
}: CheckOptions = {}): Check[] {
  const o = system ?? thisOs();
  const p: WinTasks.SetupProbe = probe ?? {
    which: (c) => which(c, env),
    run: (c, a) => {
      const exe = which(c, env);
      return exe === null ? null : run(exe, a);
    },
    exists: (f) => fs.existsSync(f),
  };
  const winRows = o === 'windows' ? WinTasks.setupRows(env, p) : [];
  const pkg = (name: string): string =>
    `Run the one-line install command again: it brings ${name} for this user.   ${INSTALL_AGAIN}`;
  const out: Check[] = [];
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  out.push({
    id: 'node',
    title: `Node.js ${process.versions.node}`,
    ok: nodeMajor >= 22,
    cause: nodeMajor >= 22 ? '' : `The panel needs Node.js 22; this is ${process.versions.node}.`,
    fix:
      nodeMajor >= 22
        ? ''
        : `Run the install command again: its bundle brings Node.js 22.   ${o === 'windows' ? WinTasks.INSTALL_PS1_LINE : INSTALL_AGAIN}`,
  });
  out.push(...winRows.filter((r) => r.id === 'git_bash'));
  const tmux = o === 'windows' || ne(which('tmux', env));
  if (o !== 'windows')
    out.push({
      id: 'tmux',
      title: 'tmux (keeps sessions running)',
      ok: tmux,
      cause: tmux ? '' : 'tmux is missing, so the panel cannot run Claude sessions.',
      fix: tmux ? '' : pkg('tmux'),
      ...(!tmux && o === 'macos'
        ? { actions: [{ id: 'install-tmux', label: 'Install again', note: 'opens Terminal with the command' }] }
        : {}),
    });
  const claude = ne(which('claude', env));
  out.push({
    id: 'claude',
    title: 'Claude Code',
    ok: claude,
    cause: claude ? '' : 'Claude Code is not installed on this computer.',
    fix: claude
      ? ''
      : 'Install it, then log in once by running "claude":   curl -fsSL https://claude.ai/install.sh | bash',
    ...(!claude && o === 'macos'
      ? {
          actions: [{ id: 'install-claude', label: 'Install Claude Code', note: 'opens Terminal with the command' }],
        }
      : {}),
  });
  out.push(codexCheck(o, env));
  out.push(ompCheck(o, env));
  out.push(agyCheck(o, env));
  out.push(opencodeCheck(o, env));
  if (o === 'windows') out.push(...winRows.filter((r) => r.id === 'python3'));
  else {
    const py = ne(which('python3', env));
    out.push({
      id: 'python3',
      title: 'Python 3 (runs the brain)',
      ok: py,
      cause: py ? '' : 'python3 is missing, so the brain cannot run.',
      fix: py ? '' : pkg('python3'),
    });
  }
  if (otherDevices && !cloudHost) {
    const blocked = firewallBlocksNode(env);
    if (blocked !== null) out.push(firewallCheck(blocked));
  }
  const up = truthy(brainUp);
  if (brainUp !== null && cloudHost) {
    out.push({
      id: 'brain',
      title: 'Your cloud brain',
      ok: up,
      cause: up ? '' : `Your cloud brain at ${cloudHost} does not answer, or it refused this panel's key.`,
      fix: up
        ? ''
        : 'Check that the server is switched on. If it still fails, connect again with a new link in step 3 (manage page: Change the brain).',
    });
  } else if (brainUp !== null) {
    out.push({
      id: 'brain',
      title: 'Brain service',
      ok: up,
      cause: up ? '' : 'The brain service is not answering on this computer.',
      fix: up ? '' : `Start it: ${python().display} brain/brain.py serve   (step 4 can keep it running)`,
    });
  }
  return out;
}

export interface KeepOn {
  ok: boolean;
  detail: string;
  fix: string;
  actions?: Action[];
  steps?: string[];
}

export function keepOnCheck(env: NodeJS.ProcessEnv = process.env, wsl: boolean = isWsl()): KeepOn {
  const o = wsl ? 'windows' : thisOs();
  if (ne(env['CC_SETUP_FAKE_SLEEP']))
    return { ok: false, detail: 'This computer goes to sleep after 10 minutes.', fix: 'test fault' };
  if (o === 'macos') {
    const pm = run('pmset', ['-g']) ?? '';
    const m = /^\s*sleep\s+(\d+)/m.exec(pm);
    const mins = m ? Number(m[1]) : null;
    if (mins === 0)
      return { ok: true, detail: 'This Mac never sleeps on its own (System Settings → Energy).', fix: '' };
    return {
      ok: false,
      detail:
        mins !== null && !Number.isNaN(mins)
          ? `This Mac sleeps after ${String(mins)} minutes without use.`
          : 'Could not read the sleep setting.',
      fix: 'System Settings → Energy (or Battery → Options): turn on "Prevent automatic sleeping when the display is off", and keep it plugged in.',
      actions: [
        {
          id: 'keep-awake',
          label: 'Keep this Mac awake while plugged in',
          note: 'macOS asks for your Mac password once. That is all.',
        },
        { id: 'open-energy', label: 'Open System Settings' },
      ],
      steps: [
        'In System Settings → Battery, click Options…',
        'Turn on "Prevent automatic sleeping on power adapter when the display is off", then click Done.',
        'Keep this Mac plugged in. This page checks again by itself.',
      ],
    };
  }
  if (o === 'linux') {
    const masked = (run('systemctl', ['is-enabled', 'sleep.target']) ?? '').includes('masked');
    const server = !ne(env['DISPLAY']) && !ne(env['WAYLAND_DISPLAY']);
    if (masked || server)
      return {
        ok: true,
        detail: masked
          ? 'Sleep is turned off on this machine.'
          : 'This looks like a server without a desktop; servers normally do not sleep.',
        fix: '',
      };
    return {
      ok: false,
      detail: 'This Linux desktop may go to sleep.',
      fix: 'Turn off automatic suspend in Settings → Power, or run: sudo systemctl mask sleep.target suspend.target',
    };
  }
  return {
    ok: false,
    detail: 'Windows may go to sleep.',
    fix: 'Settings → System → Power: set "When plugged in, put my device to sleep after" to Never.',
  };
}

export interface DiagnosticsOptions {
  home: string;
  logFile: string;
  env?: NodeJS.ProcessEnv;
  brainUp?: unknown;
}

export function diagnostics({ home, logFile, env = process.env, brainUp = null }: DiagnosticsOptions): string {
  const loc = cloudBrain(home, agentFile(env));
  const claude = ne(which('claude', env)) ? (run('claude', ['--version']) ?? '') || 'found' : 'missing';
  const lines = [
    `Thoth diagnostics  ${new Date().toISOString()}`,
    `os: ${os.type()} ${os.release()} ${os.arch()}${isWsl() ? ' (WSL on Windows)' : ''}   node: ${process.versions.node}`,
    `tmux: ${(run('tmux', ['-V']) ?? '') || 'missing'}   python3: ${(run(...pyArgs(['--version'])) ?? '') || 'missing'}   claude: ${claude}`,
    '',
  ];
  if (loc)
    lines.push(`brain: cloud ${loc.url} as the device '${loc.device}' (its token is in ${loc.file}, not shown)`, '');
  for (const c of checks({ env, brainUp, cloudHost: loc ? loc.url : '' }))
    lines.push(`${c.ok ? 'ok  ' : 'FAIL'} ${c.title}${c.ok ? '' : `: ${c.cause} Fix: ${c.fix}`}`);
  const s = load(home);
  const brain = s.brain === CLOUD ? 'cloud' : s.brain || '-';
  const devices = s.devices
    .map(
      (d) => `${d.name}(${String(d.os)}${d.self === true ? ',this' : ''}${d.connected === true ? ',connected' : ''})`,
    )
    .join(' ');
  lines.push('', `setup: step ${String(s.step)}, done ${String(s.done)}, brain ${brain}, devices ${devices}`);
  try {
    const tail = fs.readFileSync(logFile, 'utf8').split('\n').slice(-40).join('\n');
    lines.push('', 'server log (last 40 lines):', tail);
  } catch {}
  return lines
    .join('\n')
    .replaceAll(/(Bearer\s+|token=)[\w.~+/=-]+/g, '[hidden]')
    .replaceAll(/(ccbrain:\/\/[^#\s]*#)[\w.~-]+/g, '$1[hidden]');
}
