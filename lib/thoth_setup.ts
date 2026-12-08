import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { hostName, readJson } from './devices.ts';
import { TOKEN_REFUSED } from './first_device.ts';
import { WHERE as APPROVE_WHERE, spaced } from './join_requests.ts';
import { pyArgs } from './python.ts';
import * as Setup from './setup.ts';
import * as WslHost from './wsl_host.ts';

const OLD_ROLES: readonly string[] = ['main', 'helper'];
const NAME = /^[a-z\d][a-z\d-]{0,30}$/;
const CODE = /^[A-Za-z\d]{4}-[A-Za-z\d]{4}(-[A-Za-z\d]{2}|(-[A-Za-z\d]{4}){4})?$/;
const MAX_WAIT_SECS = 600;

export interface SetupOptions {
  join: string;
  hub: string;
  name: string;
  wait: number;
  connect: string;
}

export const USAGE =
  'usage: thoth setup [--hub <https://cloud-brain>] [--join <code>] [--connect <ccbrain://link>] [--name <name>] [--wait <seconds>]';

export function parseArgs(argv: readonly string[]): SetupOptions {
  const o: SetupOptions = { join: '', hub: '', name: '', wait: 0, connect: '' };
  let role = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    const eq = a.indexOf('=');
    const key = a.startsWith('--') && eq > 0 ? a.slice(0, eq) : a;
    const value = (): string => {
      if (key !== a) return a.slice(eq + 1);
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value\n${USAGE}`);
      i++;
      return v;
    };
    if (key === '--role') role = value();
    else if (key === '--join') o.join = value().trim();
    else if (key === '--hub') o.hub = value().trim();
    else if (key === '--name') o.name = value().trim().toLowerCase();
    else if (key === '--wait') o.wait = Number(value());
    else if (key === '--connect') o.connect = value().trim();
    else throw new Error(`unknown argument: ${a}\n${USAGE}`);
  }
  if (role !== '' && !OLD_ROLES.includes(role)) throw new Error(`--role is not needed any more\n${USAGE}`);
  if (o.join && !CODE.test(o.join)) throw new Error(`--join: "${o.join}" is not a join code (like ABCD-EFGH-12)`);
  if (o.name && !NAME.test(o.name)) throw new Error(`--name: use letters, digits and "-" (up to 31)`);
  if (o.hub) o.hub = cloudHub(o.hub);
  if (o.connect && !Setup.parseConnectLink(o.connect))
    throw new Error('--connect: not a first-device link (ccbrain://<host>/#code=<code>)');
  if (!(Number.isFinite(o.wait) && o.wait >= 0 && o.wait <= MAX_WAIT_SECS))
    throw new Error(`--wait: seconds from 0 to ${String(MAX_WAIT_SECS)}`);
  return o;
}

export class HubError extends Error {
  readonly plainHttp: boolean;
  constructor(message: string, plainHttp: boolean) {
    super(message);
    this.plainHttp = plainHttp;
  }
}

export function cloudHub(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new HubError(`--hub: "${raw}" is not an address (like https://brain.example.com)`, false);
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local))
    throw new HubError(`--hub: the cloud brain needs https:// ("${raw}")`, u.protocol === 'http:');
  return u.origin;
}

interface AgentRun {
  code: number;
  out: string;
}
export interface Deps {
  home: string;
  agentFile: string;
  health: (hub: string) => Promise<{ ok: boolean; error?: string }>;
  agent: (args: string[], env: Record<string, string>) => Promise<AgentRun>;
  refused: (hub: string, token: string) => Promise<boolean>;
  fromPage?: boolean;
}

export async function health(hub: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await fetch(`${hub}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    const j = (await r.json().catch(() => null)) as { ok?: unknown } | null;
    return r.ok && j?.ok === true
      ? { ok: true }
      : { ok: false, error: `status ${String(r.status)}, not a cloud brain` };
  } catch (e) {
    const cause = (e as { cause?: { code?: string; message?: string } }).cause;
    return { ok: false, error: cause?.code ?? cause?.message ?? (e as Error).message };
  }
}

export async function refused(hub: string, token: string): Promise<boolean> {
  try {
    const r = await fetch(`${hub}/api/devices`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    const j = (await r.json().catch(() => null)) as { error?: unknown } | null;
    return r.status === 401 && j?.error === TOKEN_REFUSED;
  } catch {
    return false;
  }
}

async function dropRefused(home: string, agentFile: string, d: Deps): Promise<string[]> {
  const gone: string[] = [];
  for (const file of [deviceFile(home), agentFile]) {
    const c = readConf(file);
    if (!c || !joinedConf(c) || !(await d.refused(c.hub ?? '', c.token ?? ''))) continue;
    fs.rmSync(file, { force: true });
    if (file === deviceFile(home)) fs.rmSync(path.join(home, 'cloud-device-collector-state.json'), { force: true });
    gone.push(file);
  }
  return gone;
}

export function agentRunner(root: string, home: string): Deps['agent'] {
  return (args, env) =>
    new Promise((resolve) => {
      const waitSecs = Number(env['CC_DEVICE_WAIT_SECS'] ?? 0);
      execFile(
        ...pyArgs(['-I', path.join(root, 'device', 'device_agent.py'), ...args]),
        { env: { ...process.env, ...env, CC_DEVICE_CONF: deviceFile(home) }, timeout: (waitSecs + 150) * 1000 },
        (err, out, errOut) => {
          const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
          resolve({ code, out: `${out}${errOut}${err && typeof err.code !== 'number' ? err.message : ''}` });
        },
      );
    });
}

interface DeviceConf {
  hub?: string;
  device?: string;
  token?: string;
  mode?: string;
  pending_id?: string;
  digits?: string;
}
const readConf = (file: string): DeviceConf | null => readJson(file) as DeviceConf | null;
export const deviceFile = (home: string): string => path.join(home, 'cloud-device.json');
const joinedConf = (c: DeviceConf | null): boolean => Boolean(c?.token) && c?.mode === 'cloud';

export function joinState(
  home: string,
  agentFile: string,
): { state: 'joined' | 'pending' | 'none'; hub: string; device: string; via?: 'panel' | 'agent'; digits?: string } {
  const own = readConf(deviceFile(home));
  if (own && joinedConf(own)) return { state: 'joined', hub: own.hub ?? '', device: own.device ?? '', via: 'panel' };
  const agent = readConf(agentFile);
  if (agent && joinedConf(agent))
    return { state: 'joined', hub: agent.hub ?? '', device: agent.device ?? '', via: 'agent' };
  if (own && typeof own.pending_id === 'string' && own.pending_id !== '' && own.mode === 'cloud')
    return { state: 'pending', hub: own.hub ?? '', device: own.device ?? '', digits: spaced(own.digits) };
  return { state: 'none', hub: '', device: '' };
}

export interface Step {
  step: 'setup' | 'join';
  status: 'done' | 'unchanged' | 'pending' | 'failed';
  message: string;
}
export interface SetupResult {
  code: number;
  steps: Step[];
}

export function markDone(home: string): Step {
  const s = Setup.load(home);
  if (s.done && fs.existsSync(path.join(home, 'setup.json')))
    return { step: 'setup', status: 'unchanged', message: 'This computer is already set up.' };
  s.done = true;
  s.step = 5;
  Setup.save(home, s);
  return { step: 'setup', status: 'done', message: `Set up in ${path.join(home, 'setup.json')}.` };
}

function markCloud(home: string): void {
  const s = Setup.load(home);
  if (s.brain === Setup.CLOUD && s.keepOn && s['left'] === undefined) return;
  s.brain = Setup.CLOUD;
  s.keepOn = true;
  delete s['left'];
  Setup.save(home, s);
}

const printable = (t: string): string => t.replaceAll(/\p{Cc}/gu, '');
const lastLines = (t: string, n = 3): string => printable(t.trim().split('\n').slice(-n).join(' ')).slice(0, 400);

async function joinCloud(o: SetupOptions, d: Deps): Promise<Step> {
  const step = (status: Step['status'], message: string): Step => ({ step: 'join', status, message });
  const now = joinState(d.home, d.agentFile);
  if (now.state === 'joined') {
    if (o.hub && now.hub !== o.hub)
      return step(
        'failed',
        `This computer already joined another brain (${now.hub}) as '${now.device}'. To move it, remove ${now.via === 'agent' ? d.agentFile : deviceFile(d.home)} and run this command again.`,
      );
    markCloud(d.home);
    return step('unchanged', `Already joined the cloud brain at ${now.hub} as '${now.device}'.`);
  }
  let hub = o.hub;
  if (!hub && now.state === 'pending') {
    try {
      hub = cloudHub(now.hub);
    } catch (e) {
      return step('failed', `${(e as Error).message} in ${deviceFile(d.home)}. Run again with --hub.`);
    }
  }
  if (!hub)
    return step('failed', 'Not joined to a brain yet. Add --hub <https address of your cloud brain> (shown in Thoth).');
  const h = await d.health(hub);
  if (!h.ok)
    return step(
      'failed',
      `The cloud brain at ${hub} does not answer${h.error === undefined ? '' : ` (${h.error})`}. Check the address.`,
    );

  const waitEnv = (secs: number): Record<string, string> => ({
    CC_DEVICE_WAIT_SECS: String(Math.max(secs, 0.1)),
    CC_DEVICE_POLL_SECS: String(Math.min(3, Math.max(secs, 0.1))),
  });
  const join = (): Promise<AgentRun> =>
    d.agent(
      ['join', hub, ...(o.name ? ['--name', o.name] : []), '--no-wait'],
      o.join ? { CC_DEVICE_JOIN_CODE: o.join } : {},
    );
  let run: AgentRun;
  const asked = now.state === 'pending' && now.hub === hub && !o.join;
  if (asked && (!o.name || o.name === now.device)) {
    run = await d.agent(['wait'], waitEnv(o.wait));
    if (run.code === 5) {
      fs.rmSync(deviceFile(d.home), { force: true });
      run = await join();
    }
  } else {
    if (asked) fs.rmSync(deviceFile(d.home), { force: true });
    run = await join();
  }
  if (run.code === 6 && o.wait > 0) run = await d.agent(['wait'], waitEnv(o.wait));
  if (run.code === 4)
    return step('failed', 'The owner chose Ignore in Thoth. Ask them to choose Unignore, then run this command again.');
  if (run.code !== 0 && run.code !== 6)
    return step('failed', `Joining failed: ${lastLines(run.out) || `device agent exit ${String(run.code)}`}`);
  const after = joinState(d.home, d.agentFile);
  if (after.state === 'joined' && after.hub === hub) {
    markCloud(d.home);
    return step('done', `Joined the cloud brain at ${hub} as '${after.device}'.`);
  }
  if (after.state === 'pending')
    return step(
      'pending',
      `Asked the cloud brain at ${hub} to let '${after.device}' join.${after.digits !== undefined && after.digits !== '' ? ` Confirmation digits: ${after.digits}. Approve only if that computer shows the same digits.` : ''}`,
    );
  return step('failed', `Joining failed: ${lastLines(run.out) || `device agent exit ${String(run.code)}`}`);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

export async function setup(o: SetupOptions, d: Deps): Promise<SetupResult> {
  const fail = (message: string): SetupResult => ({ code: 1, steps: [{ step: 'join', status: 'failed', message }] });
  let opts = o;
  const dropped =
    (o.join || o.connect || o.hub) && joinState(d.home, d.agentFile).state === 'joined'
      ? await dropRefused(d.home, d.agentFile, d)
      : [];
  const link = o.connect ? Setup.parseConnectLink(o.connect) : null;
  if (link) {
    if (o.hub && hostOf(o.hub) !== link.host)
      return fail(`--hub ${o.hub} is not the brain of the --connect link (${link.host}).`);
    const joined = joinState(d.home, d.agentFile);
    if (joined.state !== 'none' && joined.hub !== '' && hostOf(joined.hub) !== link.host)
      return fail(
        `This computer joined ${joined.hub}. To use the brain of this link instead, remove ${joined.via === 'agent' ? d.agentFile : deviceFile(d.home)} first, then run this command again.`,
      );
    opts = { ...o, hub: o.hub || link.url, join: o.join || link.code, name: o.name || hostName() };
  } else if (!o.hub && joinState(d.home, d.agentFile).state === 'none')
    return fail('Not joined to a brain yet. Add --hub <https address of your cloud brain> (shown in Thoth).');
  const mark = d.fromPage === true ? [] : [markDone(d.home)];
  const j = await joinCloud(opts, d);
  const steps = [...mark, j];
  if (dropped.length > 0)
    j.message = `Removed ${dropped.join(' and ')}: the brain refuses its token (revoked or removed). ${j.message}`;
  if (link && (j.status === 'done' || j.status === 'unchanged')) {
    const s = Setup.load(d.home);
    s.cloud = { host: hostOf(opts.hub), connectedAt: Date.now() };
    Setup.save(d.home, s);
  }
  const code = steps.some((s) => s.status === 'failed') ? 1 : steps.some((s) => s.status === 'pending') ? 6 : 0;
  return { code, steps };
}

export function formatSetup(r: SetupResult): string {
  const mark = { done: 'done     ', unchanged: 'unchanged', pending: 'waiting  ', failed: 'FAILED   ' };
  const lines = r.steps.map((s) => `  ${mark[s.status]}  ${s.step}: ${printable(s.message)}`);
  let tail = 'Setup is complete.';
  if (r.code === 6)
    tail = `Waiting for Approve.\n${APPROVE_WHERE}\nAfter the owner chooses Approve there, run the same command again.`;
  else if (r.code !== 0) tail = 'Setup is not complete. Fix the step above and run the same command again.';
  return ['Thoth setup', ...lines, tail].join('\n');
}

export interface DoctorDeps extends Pick<Deps, 'home' | 'agentFile' | 'health'> {
  appDir: string;
  nodeVersion: string;
  which: (cmd: string) => string | null;
  claudeLoggedIn: () => boolean;
  wsl?: boolean;
  run?: (cmd: string, args: string[]) => string | null;
  platform?: NodeJS.Platform;
}
interface DoctorCheck {
  id: 'installed' | 'joined' | 'claude' | 'claude_login' | 'brain' | 'wsl_systemd' | 'wsl_interop' | 'windows_build';
  ok: boolean;
  detail: string;
  fix: string;
}
export interface DoctorReport {
  ok: boolean;
  device: string;
  hub: string;
  os: string;
  checks: DoctorCheck[];
}

const WSL_SYSTEMD_FIX =
  'turn on systemd: sudo sh -c \'printf "[boot]\\nsystemd=true\\n" >> /etc/wsl.conf\', then in Windows (PowerShell) run: wsl.exe --shutdown, and open Ubuntu again';
const WSL_INTEROP_FIX =
  'turn on Windows interop: in /etc/wsl.conf remove "enabled=false" under [interop] and "appendWindowsPath=false", then in Windows (PowerShell) run: wsl.exe --shutdown, and open Ubuntu again';

function wslChecks(run: NonNullable<DoctorDeps['run']>, add: (c: DoctorCheck) => void): void {
  const systemd = run('systemctl', ['--user', 'show-environment']) !== null;
  add({
    id: 'wsl_systemd',
    ok: systemd,
    detail: systemd ? 'systemd is on in WSL' : 'systemd is off in WSL (systemctl --user does not answer)',
    fix: WSL_SYSTEMD_FIX,
  });
  const [cmd, args] = WslHost.BUILD_CMD;
  const out = run(cmd, args);
  const build = WslHost.buildFrom(out);
  add({
    id: 'wsl_interop',
    ok: out !== null,
    detail: out === null ? 'powershell.exe does not run from WSL' : 'Windows programs run from WSL',
    fix: WSL_INTEROP_FIX,
  });
  if (out === null) return;
  add({
    id: 'windows_build',
    ok: build === null || build >= WslHost.MIN_BUILD,
    detail: build === null ? 'Windows build could not be read' : `Windows build ${String(build)}`,
    fix: `WSL 2 needs Windows 10 version 2004 (build ${String(WslHost.MIN_BUILD)}) or newer: run Windows Update`,
  });
}

export async function doctor(d: DoctorDeps): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const add = (id: DoctorCheck['id'], ok: boolean, detail: string, fix: string): void => {
    checks.push({ id, ok, detail, fix: ok ? '' : fix });
  };
  const missing: string[] = [];
  const [major = 0, minor = 0] = d.nodeVersion.replace(/^v/, '').split('.').map(Number);
  if (!(major > 22 || (major === 22 && minor >= 18))) missing.push(`Node.js 22.18+ (found ${d.nodeVersion})`);
  if (!fs.existsSync(path.join(d.appDir, 'server.ts'))) missing.push(`Thoth (${d.appDir}/server.ts)`);
  const win = d.platform === 'win32';
  if (!win) for (const c of ['tmux', 'python3']) if (d.which(c) === null) missing.push(c);
  add(
    'installed',
    missing.length === 0,
    missing.length ? `missing: ${missing.join(', ')}` : `Thoth in ${d.appDir}`,
    win
      ? 'run the install command again in PowerShell: irm https://thoth.build/install.ps1 | iex'
      : 'run the one-line install command from the Thoth website again (curl ... install.sh | bash)',
  );
  const j = joinState(d.home, d.agentFile);
  const joinDetail = {
    joined: `joined ${j.hub} as '${j.device}'`,
    pending: `asked ${j.hub} to join as '${j.device}'; waiting for Approve`,
    none: 'not joined to a cloud brain',
  }[j.state];
  add(
    'joined',
    j.state === 'joined',
    joinDetail,
    j.state === 'pending'
      ? 'Approve this computer in Thoth on any of your other computers, then run thoth setup again'
      : 'thoth setup --hub <cloud brain> [--join <code>]',
  );
  const claude = d.which('claude');
  add(
    'claude',
    claude !== null,
    claude ?? 'claude not found',
    win ? 'in PowerShell: irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash',
  );
  const login = claude !== null && d.claudeLoggedIn();
  add('claude_login', login, login ? 'logged in' : 'no Claude login found', 'run: claude   then type /login');
  let hubOk = true;
  try {
    if (j.hub) cloudHub(j.hub);
  } catch {
    hubOk = false;
  }
  if (j.hub && !hubOk)
    add('brain', false, `${j.hub} is not a cloud brain address`, 'thoth setup --hub <https address>');
  else if (j.hub) {
    const h = await d.health(j.hub);
    add(
      'brain',
      h.ok,
      h.ok ? `${j.hub} answers` : `${j.hub} does not answer${h.error === undefined ? '' : ` (${h.error})`}`,
      'check the network; the cloud brain must be switched on',
    );
  } else add('brain', false, 'no cloud brain yet', 'thoth setup --hub <cloud brain>');
  const wsl = d.wsl === true && d.run !== undefined;
  if (wsl && d.run)
    wslChecks(d.run, (c) => {
      add(c.id, c.ok, c.detail, c.fix);
    });
  const os = wsl ? WslHost.WSL_OS : Setup.thisSystem(false);
  return { ok: checks.every((c) => c.ok), device: j.device, hub: j.hub, os, checks };
}
