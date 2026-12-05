import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export { DEFAULT_APP } from './permissions.ts';

export interface AppInfo {
  repo: string;
  source: string;
  commit: string;
  built: string;
}

const OUTPUTS = new Set(['.build', 'build', '.swiftpm']);

export function appSource(root: string): string {
  const base = path.join(root, 'macos');
  if (!fs.existsSync(base)) return '';
  const files: string[] = [];
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(base, rel), { withFileTypes: true })) {
      if (e.name.startsWith('.') || (rel === '' && OUTPUTS.has(e.name))) continue;
      const r = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) files.push(r);
    }
  };
  walk('');
  const h = crypto.createHash('sha256');
  for (const f of files.sort()) {
    h.update(`${f}\0`);
    h.update(fs.readFileSync(path.join(base, f)));
    h.update('\0');
  }
  return h.digest('hex');
}

export function readApp(app: string): AppInfo | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8');
  } catch {
    return null;
  }
  const key = (k: string): string =>
    new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`).exec(text)?.[1]?.trim() ?? '';
  return {
    repo: key('CCPanelRepo'),
    source: key('CCPanelSource'),
    commit: key('CCPanelCommit'),
    built: key('CFBundleVersion'),
  };
}

const realOrSame = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

export function appBuildReason(
  platform: string,
  app: AppInfo | null,
  root: string,
  source: string,
  real: (p: string) => string = realOrSame,
): string {
  if (platform !== 'darwin' || app === null || source === '') return '';
  if (app.repo === '' || real(app.repo) !== real(root)) return '';
  if (app.source === source) return '';
  return app.source === '' ? 'macos/ changed (the app does not say what it was built from)' : 'macos/ changed';
}

const NOT_RELAUNCHED = 3;

export function buildCommand(root: string, app: string): { cmd: string; args: string[] } {
  return {
    cmd: '/bin/bash',
    args: [
      '-c',
      `"$0/macos/build-app.sh" || exit 1; "$0/scripts/restart-app.sh" "$1" || exit ${String(NOT_RELAUNCHED)}`,
      root,
      app,
    ],
  };
}

function relaunchError(log: string): string {
  const note = log
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('Note: '))
    .pop();
  return (note ?? '').slice('Note: '.length, 'Note: '.length + 200);
}

export function buildError(log: string): string {
  const lines = log
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const compiler = lines.filter((l) => /:\d+:\d+: error:/.test(l)).pop();
  const err = lines.filter((l) => /\berror\b/i.test(l)).pop();
  return (compiler ?? err ?? lines.pop() ?? '').slice(0, 200);
}

export const APP_BUILD_LIMIT_MS = 20 * 60 * 1000;
export const pidFile = (home: string): string => path.join(home, 'app-build.pid');

const commandOf = (pid: number): string => {
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
  } catch {
    return '';
  }
};

export function stopBuild(home: string, command: (pid: number) => string = commandOf): boolean {
  let pid: number;
  try {
    pid = Number(fs.readFileSync(pidFile(home), 'utf8').trim());
  } catch {
    return false;
  }
  fs.rmSync(pidFile(home), { force: true });
  if (!Number.isInteger(pid) || pid <= 1 || !command(pid).includes('macos/build-app.sh')) return false;
  try {
    process.kill(-pid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}

export interface BuildOptions {
  root: string;
  app: string;
  home: string;
  onEnd: (error: string) => void;
  limitMs?: number | undefined;
}

export function startBuild(o: BuildOptions): void {
  stopBuild(o.home);
  const logFile = path.join(o.home, 'app-build.log');
  const log = fs.openSync(logFile, 'w', 0o600);
  const { cmd, args } = buildCommand(o.root, o.app);
  const child = spawn(cmd, args, {
    detached: true,
    stdio: ['ignore', log, log],
    cwd: o.root,
    env: {
      ...process.env,
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin:${process.env['PATH'] ?? ''}`,
    },
  });
  fs.closeSync(log);
  if (child.pid !== undefined) fs.writeFileSync(pidFile(o.home), `${String(child.pid)}\n`, { mode: 0o600 });
  let ended = false;
  const end = (error: string): void => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    if (child.pid !== undefined && fs.existsSync(pidFile(o.home))) {
      try {
        if (fs.readFileSync(pidFile(o.home), 'utf8').trim() === String(child.pid)) fs.rmSync(pidFile(o.home));
      } catch {}
    }
    o.onEnd(error);
  };
  const limit = o.limitMs ?? APP_BUILD_LIMIT_MS;
  let timedOut = false;
  const kill = (signal: NodeJS.Signals): void => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, signal);
    } catch {}
  };
  const timer = setTimeout(() => {
    timedOut = true;
    kill('SIGTERM');
    setTimeout(() => {
      if (!ended) kill('SIGKILL');
    }, 5000).unref();
  }, limit);
  timer.unref();
  child.on('error', (e) => {
    end(`the app build did not start: ${e.message}`);
  });
  child.on('close', (code) => {
    if (timedOut) {
      end(
        `the app build took longer than ${limit >= 60_000 ? `${String(Math.round(limit / 60_000))} minutes` : `${String(limit)} ms`} and was stopped`,
      );
      return;
    }
    if (code === 0) {
      end('');
      return;
    }
    let text = '';
    try {
      text = fs.readFileSync(logFile, 'utf8');
    } catch {}
    if (code === NOT_RELAUNCHED) {
      end(`the app was built but not relaunched: ${relaunchError(text) || `exit ${String(code)}`}`);
      return;
    }
    end(`the app did not build: ${buildError(text) || `exit ${String(code)}`}`);
  });
}
