import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface Build {
  version: string;
  commit: string;
  time: number;
}

const SHA = /^[\da-f]{40}$/;
export const UPDATE_ID = /^[\da-f]{16}$/;
export const newUpdateId = (): string => crypto.randomBytes(8).toString('hex');
export const MAX_BUNDLE = 30 * 1024 * 1024;
export const MAX_BODY = Math.ceil((MAX_BUNDLE * 4) / 3) + 64 * 1024;
export const PREFIX = 'claude-panel/';
export const STATUS_FILE = 'update.json';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function parseBuildFile(text: string | null): { commit: string; time: number } | null {
  const m = /^([\da-f]{40}) (\d{1,12})\s*$/.exec(text ?? '');
  return m ? { commit: m[1] ?? '', time: Number(m[2]) } : null;
}

export function readBuild(root: string, version: string): Build {
  if (fs.existsSync(path.join(root, '.git'))) {
    try {
      const out = execFileSync('git', ['log', '-1', '--format=%H %ct'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const b = parseBuildFile(out);
      if (b) return { version, ...b };
    } catch {}
    return { version, commit: '', time: 0 };
  }
  let text: string | null;
  try {
    text = fs.readFileSync(path.join(root, 'BUILD'), 'utf8');
  } catch {
    text = null;
  }
  return { version, ...(parseBuildFile(text) ?? { commit: '', time: 0 }) };
}

export function cleanBuild(v: unknown): Build | null {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
  if (!o) return null;
  const time = typeof o['time'] === 'number' && Number.isInteger(o['time']) && o['time'] > 0 ? o['time'] : 0;
  const commit = SHA.test(str(o['commit'])) ? str(o['commit']) : '';
  return { version: str(o['version']).slice(0, 40), commit, time: commit ? time : 0 };
}

export function behind(own: Build, helper: Build | null): boolean {
  if (!own.commit) return false;
  if (helper === null || helper.commit === '') return true;
  if (helper.commit === own.commit) return false;
  return helper.time < own.time;
}

export function olderHelperError(device: string, status: number, json: unknown): string | null {
  const e = typeof json === 'object' && json !== null ? str((json as Record<string, unknown>)['error']) : '';
  return status === 404 && e === 'Unknown action' ? `${device} runs an older Thoth: update it` : null;
}

export interface Status {
  id: string;
  state: string;
  error: string;
  commit: string;
}
export const STATES: readonly string[] = ['installing', 'restarting', 'building', 'done', 'failed', 'app-failed'];

export function readStatus(home: string): Status | null {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(home, STATUS_FILE), 'utf8')) as Record<string, unknown>;
    const s: Status = {
      id: str(o['id']),
      state: str(o['state']),
      error: str(o['error']).slice(0, 300),
      commit: str(o['commit']),
    };
    return UPDATE_ID.test(s.id) && STATES.includes(s.state) ? s : null;
  } catch {
    return null;
  }
}

export function writeStatus(home: string, s: Status): void {
  fs.mkdirSync(home, { recursive: true });
  const p = path.join(home, STATUS_FILE);
  const tmp = `${p}.${String(process.pid)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, p);
}

export function settleAfterStart(s: Status | null, own: Build, appBuild = ''): Status | null {
  if (s?.state === 'building') return appBuild ? s : { ...s, state: 'done', error: '' };
  if (s?.state !== 'restarting') return s;
  return s.commit === own.commit
    ? { ...s, state: appBuild ? 'building' : 'done', error: '' }
    : {
        ...s,
        state: 'failed',
        error: `after the restart this computer still runs ${own.commit.slice(0, 12) || 'an unknown build'}`,
      };
}

export function settleBuildEnd(now: Status | null, id: string, error: string): Status | null {
  if (now?.id !== id || now.state !== 'building') return null;
  return { ...now, state: error ? 'app-failed' : 'done', error: error.slice(0, 300) };
}

export function busyError(running: string, now: Status | null): string {
  const install = running !== '' && !(now?.id === running && (now.state === 'failed' || now.state === 'app-failed'));
  return install || now?.state === 'building' ? 'An update is already running on this computer' : '';
}

export function appFailed(
  own: Build,
  build: Build | null,
  status: { id: string; state: string; error: string } | null,
): boolean {
  return status?.state === 'app-failed' && own.commit !== '' && build?.commit === own.commit;
}

export function statusReader(
  home: string,
  everyMs = 1000,
): { get: (now?: number) => Status | null; reset: () => void } {
  let at = -Infinity,
    status: Status | null = null;
  return {
    get(now = Date.now()) {
      if (now - at >= everyMs) {
        status = readStatus(home);
        at = now;
      }
      return status;
    },
    reset() {
      at = -Infinity;
    },
  };
}

export const statusView = (s: Status | null): { id: string; state: string; error: string } | null =>
  s ? { id: s.id, state: s.state, error: s.error } : null;

export interface UpdateRequest {
  updateId: string;
  commit: string;
  time: number;
  bundle: Buffer;
}

export function parseRequest(body: Record<string, unknown>): UpdateRequest {
  const updateId = str(body['updateId']);
  if (!UPDATE_ID.test(updateId)) throw new Error('Bad update id');
  const commit = str(body['commit']);
  if (!SHA.test(commit)) throw new Error('Bad commit');
  const time = body['time'];
  if (typeof time !== 'number' || !Number.isInteger(time) || time <= 0) throw new Error('Bad commit time');
  const b64 = str(body['bundle']);
  if (b64 === '' || b64.length > MAX_BODY || !/^[A-Za-z\d+/]+={0,2}$/.test(b64)) throw new Error('Bad bundle');
  const bundle = Buffer.from(b64, 'base64');
  if (bundle.length > MAX_BUNDLE) throw new Error('The bundle is too large');
  const want = str(body['sha256']);
  if (!/^[\da-f]{64}$/.test(want)) throw new Error('Bad checksum');
  if (crypto.createHash('sha256').update(bundle).digest('hex') !== want)
    throw new Error('The bundle does not match its checksum: nothing was installed');
  return { updateId, commit, time, bundle };
}

export const updateScript = (platform: string = process.platform): string =>
  platform === 'win32' ? 'scripts/self-update.ps1' : 'scripts/self-update.sh';

export function checkList(
  list: readonly string[],
  verbose: readonly string[] = [],
  platform: string = process.platform,
): string {
  const link = verbose.find((l) => /^[hl]/.test(l) || l.includes(' link to '));
  if (link !== undefined) return `The bundle has a link: ${link.slice(0, 120)}`;
  if (list.length === 0) return 'The bundle is empty';
  for (const e of list) {
    if (!e.startsWith(PREFIX) || e.startsWith('/') || e.split('/').includes('..') || e.includes('\\'))
      return `The bundle has a bad path: ${e.slice(0, 120)}`;
  }
  const have = new Set(list);
  const need = ['server.ts', 'package.json', 'scripts/self-update.sh', 'lib/self_update.ts'];
  if (platform === 'win32') need.push(updateScript(platform));
  for (const f of need) if (!have.has(PREFIX + f)) return `The bundle is not a Thoth copy (no ${f})`;
  return '';
}

export function tarProgram(platform: string = process.platform, systemRoot = process.env['SystemRoot']): string {
  return platform === 'win32' ? `${systemRoot ?? 'C:\\Windows'}\\System32\\tar.exe` : '/usr/bin/tar';
}

export function cannotUpdate(root: string, platform: string = process.platform): string {
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32')
    return 'Remote updates work on macOS, Linux and Windows helpers only: update this computer by hand';
  if (fs.existsSync(path.join(root, '.git')))
    return 'This computer runs Thoth from a git checkout: update it with git there';
  if (!fs.existsSync(path.join(root, ...updateScript(platform).split('/')))) return 'This copy has no update script';
  return '';
}

export function windowsTask(env: NodeJS.ProcessEnv): string {
  const t = env['THOTH_TASK'] ?? '';
  return /^ThothServer(-[\w-]{1,40})?$/.test(t) ? t : '';
}

export function launchdLabel(env: NodeJS.ProcessEnv): string {
  const l = env['XPC_SERVICE_NAME'] ?? '';
  return /^com\.claudepanel\.server(\.[\w-]{1,40})?$/.test(l) ? l : '';
}

export function systemdUnit(cgroup: string): string {
  for (const line of cgroup.split('\n')) {
    const m = /^\d+:(?:name=systemd)?:(.*)$/.exec(line);
    const last = m?.[1]?.split('/').pop() ?? '';
    if (/^claude-panel-server(\.[\w-]{1,40})?\.service$/.test(last)) return last;
  }
  return '';
}

export function serviceLabel(env: NodeJS.ProcessEnv, platform: string = process.platform, cgroup?: string): string {
  if (platform === 'darwin') return launchdLabel(env);
  if (platform === 'win32') return windowsTask(env);
  if (platform !== 'linux') return '';
  let text = cgroup;
  if (text === undefined) {
    try {
      text = fs.readFileSync('/proc/self/cgroup', 'utf8');
    } catch {
      text = '';
    }
  }
  return systemdUnit(text);
}

export interface InstallOptions {
  root: string;
  bundle: string;
  home: string;
  updateId: string;
  commit: string;
  time: number;
  label: string;
  node: string;
  serverPid: number;
}

export function installCommand(
  o: InstallOptions,
  platform: string = process.platform,
  systemRoot = process.env['SystemRoot'],
): { cmd: string; args: string[] } {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const rest = [
    o.root,
    o.bundle,
    p.join(o.home, STATUS_FILE),
    o.updateId,
    o.commit,
    String(o.time),
    o.label,
    o.node,
    String(o.serverPid),
  ];
  if (!win) return { cmd: '/bin/bash', args: [p.join(o.root, 'scripts', 'self-update.sh'), ...rest] };
  return {
    cmd: `${systemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      p.join(o.root, 'scripts', 'self-update.ps1'),
      ...rest.map((a) => (a === '' ? 'none' : a)),
    ],
  };
}

export function spawnMode(platform: string): { detached: boolean; logToFile: boolean } {
  return platform === 'win32' ? { detached: false, logToFile: false } : { detached: true, logToFile: true };
}

export function startInstall(o: InstallOptions, platform: string = process.platform): void {
  const mode = spawnMode(platform);
  const log = mode.logToFile ? fs.openSync(path.join(o.home, 'update.log'), 'a', 0o600) : 'ignore';
  const { cmd, args } = installCommand(o, platform);
  const child = spawn(cmd, args, {
    detached: mode.detached,
    stdio: ['ignore', log, log],
    cwd: path.dirname(o.root),
    windowsHide: true,
  });
  child.on('error', (e) => {
    writeStatus(o.home, {
      id: o.updateId,
      state: 'failed',
      error: `the update script did not start: ${e.message}`,
      commit: o.commit,
    });
  });
  child.unref();
  if (typeof log === 'number') fs.closeSync(log);
}

export function makeBundle(root: string, out: string, commit = 'HEAD'): Promise<string> {
  return new Promise((resolve, reject) => {
    const git = fs.existsSync(path.join(root, '.git'));
    const args = git
      ? ['archive', '--format=tar.gz', `--prefix=${PREFIX}`, '-o', out, commit, '--', '.', ...productExcludes(root)]
      : [
          '-czf',
          out,
          '--exclude=./node_modules',
          '--exclude=./macos/.build',
          '--exclude=./.git',
          '--exclude=./dist',
          '-s',
          `,^\\.,${PREFIX.slice(0, -1)},`,
          '.',
        ];
    const p = spawn(git ? 'git' : 'tar', args, { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (c: Buffer) => {
      err += c.toString();
    });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`cannot make the update bundle: ${err.trim().slice(0, 300) || `exit ${String(code)}`}`));
        return;
      }
      const h = crypto.createHash('sha256');
      fs.createReadStream(out)
        .on('data', (c) => h.update(c))
        .on('error', reject)
        .on('end', () => {
          resolve(h.digest('hex'));
        });
    });
  });
}

export function productExcludes(root: string): string[] {
  let text: string;
  try {
    text = fs.readFileSync(path.join(root, 'scripts', 'product-paths.sh'), 'utf8');
  } catch {
    return [];
  }
  const m = /NOT_PRODUCT=\(([\s\S]*?)\)/.exec(text);
  return (m?.[1] ?? '')
    .split('\n')
    .flatMap((line) => line.replace(/#.*$/, '').trim().split(/\s+/))
    .filter((x) => /^[\w./-]+$/.test(x))
    .map((x) => `:(exclude)${x}`);
}

export function devLeftovers(root: string): string[] {
  if (fs.existsSync(path.join(root, '.git'))) return [];
  let dev: unknown;
  try {
    dev = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { devDependencies?: unknown })
      .devDependencies;
  } catch {
    return [];
  }
  if (typeof dev !== 'object' || dev === null) return [];
  return Object.keys(dev).filter((n) => fs.existsSync(path.join(root, 'node_modules', n)));
}

export function pruneCommand(
  node: string,
  root: string,
  platform: string,
  exists: (f: string) => boolean = fs.existsSync,
): [string, string[]] | null {
  const dir = path.dirname(node);
  const cli = [
    platform === 'win32' ? path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js') : '',
    path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].find((f) => f !== '' && exists(f));
  if (cli === undefined) return null;
  return [node, [path.join(root, 'scripts', 'prune-modules.ts'), root, '--npm', cli, '--lock', `${root}.thoth-lock`]];
}

export const PRUNE_MS = 180_000;

export type Runner = (
  cmd: string,
  args: string[],
  cwd: string,
  ms: number,
  started?: (pid: number) => void,
) => Promise<number | string>;

export const spawnRunner: Runner = (cmd, args, cwd, ms, started) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: 'ignore', windowsHide: true });
    if (child.pid !== undefined) started?.(child.pid);
    const timer = setTimeout(() => {
      resolve('timeout');
    }, ms);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve(e.message);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
  });

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

export function takeLock(lock: string, alive: (pid: number) => boolean = pidAlive): boolean {
  if (claim(lock)) return true;
  let held: boolean;
  try {
    const pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim());
    held = Number.isInteger(pid) && pid > 0 && alive(pid);
  } catch {
    try {
      held = Date.now() - fs.statSync(lock).mtimeMs < 10_000;
    } catch {
      held = false;
    }
  }
  if (held) return false;
  fs.rmSync(lock, { recursive: true, force: true });
  return claim(lock);
}

function claim(lock: string): boolean {
  try {
    fs.mkdirSync(lock);
  } catch {
    return false;
  }
  try {
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    return true;
  } catch {
    return false;
  }
}

function readPid(lock: string): number {
  try {
    return Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim());
  } catch {
    return 0;
  }
}

function swapPid(lock: string, from: number, to: number): boolean {
  try {
    if (fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim() !== String(from)) return false;
    fs.writeFileSync(path.join(lock, 'pid'), String(to));
    return true;
  } catch {
    return false;
  }
}

export async function pruneDevLeftovers(root: string, o: PruneOptions = {}): Promise<void> {
  try {
    await prune(root, o);
  } catch (e) {
    (o.log ?? console.log)(`packages: the prune failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

interface PruneOptions {
  log?: (s: string) => void;
  run?: Runner;
  command?: [string, string[]] | null;
  ms?: number;
  tries?: number;
  retryMs?: number;
}

async function prune(root: string, o: PruneOptions): Promise<void> {
  const log = o.log ?? console.log;
  const left = devLeftovers(root);
  if (!left.length) return;
  const cmd = o.command === undefined ? pruneCommand(process.execPath, root, process.platform) : o.command;
  if (!cmd) {
    log(`packages: development packages are here (${left.join(', ')}), but no npm next to ${process.execPath}`);
    return;
  }
  const lock = `${root}.thoth-lock`;
  const tries = o.tries ?? 15;
  let mine = false;
  for (let i = 0; i < tries && !mine; i++) {
    mine = takeLock(lock);
    if (!mine && i < tries - 1) await new Promise((r) => setTimeout(r, o.retryMs ?? 2000));
  }
  if (!mine) {
    log('packages: an update runs; development packages are removed at the next start');
    return;
  }
  log(`packages: this release copy has development packages (${left.join(', ')}): npm prune --omit=dev`);
  const to = { handed: false };
  let r: number | string;
  try {
    r = await (o.run ?? spawnRunner)(cmd[0], cmd[1], root, o.ms ?? PRUNE_MS, (pid) => {
      to.handed = swapPid(lock, process.pid, pid);
    });
  } finally {
    if (!to.handed && readPid(lock) === process.pid) fs.rmSync(lock, { recursive: true, force: true });
  }
  if (r === 'timeout') log('packages: the cleanup still runs; it frees the update lock when it ends');
  else if (r !== 0) log(`packages: the cleanup ended: ${String(r)}`);
  const still = devLeftovers(root);
  const gone = left.filter((n) => !still.includes(n));
  if (gone.length) log(`packages: removed ${gone.join(', ')}`);
  if (still.length) log(`packages: still here: ${still.join(', ')}`);
}
