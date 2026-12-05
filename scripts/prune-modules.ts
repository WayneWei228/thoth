import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function foreignPrebuilds(names: string[], platform: string, arch: string): string[] {
  return names.filter((n) => n !== `${platform}-${arch}`);
}

function removeEmpty(dir: string): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === '.bin') continue;
    const p = path.join(dir, e.name);
    if (e.name.startsWith('@')) removeEmpty(p);
    if (fs.readdirSync(p).length === 0) fs.rmdirSync(p);
  }
}

function prune(root: string): void {
  const nm = path.join(root, 'node_modules');
  if (!fs.existsSync(nm)) return;
  const pre = path.join(nm, 'node-pty', 'prebuilds');
  if (fs.existsSync(pre))
    for (const n of foreignPrebuilds(fs.readdirSync(pre), process.platform, process.arch))
      fs.rmSync(path.join(pre, n), { recursive: true, force: true });
  removeEmpty(nm);
}

const NPM_MS = 150_000;

const names = (lock: string): boolean => {
  try {
    return fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim() === String(process.pid);
  } catch {
    return false;
  }
};

function withNpm(root: string, npmCli: string, lock: string, waitMs: number): number {
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  for (const end = Date.now() + waitMs; !names(lock) && Date.now() < end;) Atomics.wait(sleep, 0, 0, 20);
  if (!names(lock)) return 2;
  const r = spawnSync(
    process.execPath,
    [npmCli, 'prune', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'],
    {
      cwd: root,
      stdio: 'ignore',
      windowsHide: true,
      timeout: NPM_MS,
      killSignal: 'SIGKILL',
    },
  );
  if (r.status === 0) prune(root);
  if (names(lock)) fs.rmSync(lock, { recursive: true, force: true });
  return r.status === 0 ? 0 : 1;
}

if (import.meta.main) {
  const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..'));
  const opt = (k: string): string | undefined => {
    const i = process.argv.indexOf(k);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const npmCli = opt('--npm');
  const lock = opt('--lock');
  if (npmCli !== undefined && lock !== undefined)
    process.exitCode = withNpm(root, npmCli, lock, Number(opt('--wait') ?? 5000));
  else prune(root);
}
