import crypto from 'node:crypto';
import fs from 'node:fs';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const num = (v: unknown, dflt: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);
export const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

export function socketPath(
  name: string,
  platform: NodeJS.Platform = process.platform,
  user = userTag(),
  key = '',
  base = socketBase(),
): string {
  if (platform === 'win32') return String.raw`\\.\pipe\thoth-mux-${user}-${name}-${key}`;
  return path.posix.join(base, name);
}

export function socketBase(env: NodeJS.ProcessEnv = process.env): string {
  const dir = (env['THOTH_MUX_DIR'] ?? '').trim();
  return dir || path.join(os.homedir(), '.thoth-mux');
}

function userTag(): string {
  if (process.platform === 'win32') return os.userInfo().username.replaceAll(/[^\w.-]/g, '_');
  return String(process.getuid?.() ?? 0);
}

export function keyFile(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const local = env['LOCALAPPDATA'] ?? path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'thoth-mux', `${name}.key`);
}

export function privateProblem(
  st: { uid: number; mode: number; isDirectory: () => boolean; isSocket: () => boolean; isSymbolicLink: () => boolean },
  uid: number,
  kind: 'dir' | 'socket',
): string {
  if (st.isSymbolicLink()) return 'is a symbolic link';
  if (kind === 'dir' ? !st.isDirectory() : !st.isSocket())
    return kind === 'dir' ? 'is not a folder' : 'is not a socket';
  if (st.uid !== uid) return 'belongs to another user';
  if (kind === 'dir' && (st.mode & 0o077) !== 0) return 'can be read by other users';
  return '';
}

function lstat(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

export interface Endpoint {
  path: string;
  token: string;
}

function secretFile(name: string): string {
  if (process.platform === 'win32') return keyFile(name);
  return path.join(path.dirname(socketPath(name)), `${name}.key`);
}

export function startLock(name: string): string {
  const file = `${secretFile(name)}.lock`;
  if (process.platform === 'win32') fs.mkdirSync(path.dirname(file), { recursive: true });
  else privateDir(path.dirname(file), true);
  return file;
}

function privateDir(dir: string, make: boolean): boolean {
  const uid = process.getuid?.() ?? 0;
  if (make) {
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const st = lstat(dir);
    if (st && !st.isSymbolicLink() && st.isDirectory() && st.uid === uid && (st.mode & 0o077) !== 0)
      fs.chmodSync(dir, 0o700);
  }
  const st = lstat(dir);
  if (!st) return false;
  const bad = privateProblem(st, uid, 'dir');
  if (bad) throw new Error(`${dir} ${bad}: refusing to use it`);
  return true;
}

export function clientEndpoint(name: string): Endpoint | null {
  if (process.platform !== 'win32') {
    const sock = socketPath(name);
    if (!privateDir(path.dirname(sock), false)) return null;
    const st = lstat(sock);
    if (!st) return null;
    const bad = privateProblem(st, process.getuid?.() ?? 0, 'socket');
    if (bad) throw new Error(`${sock} ${bad}: refusing to use it`);
  }
  let saved: unknown;
  try {
    saved = JSON.parse(fs.readFileSync(secretFile(name), 'utf8'));
  } catch {
    return null;
  }
  const rec = typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {};
  const token = str(rec['token']);
  const id = str(rec['id']);
  if (!/^[0-9a-f]{64}$/.test(token) || !/^[0-9a-f]{16}$/.test(id)) return null;
  const sock = process.platform === 'win32' ? socketPath(name, 'win32', userTag(), id) : socketPath(name);
  return { path: sock, token };
}

export function serverEndpoint(name: string): Endpoint {
  const token = crypto.randomBytes(32).toString('hex');
  const id = crypto.randomBytes(8).toString('hex');
  const file = secretFile(name);
  let sock: string;
  if (process.platform === 'win32') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    sock = socketPath(name, 'win32', userTag(), id);
  } else {
    sock = socketPath(name);
    privateDir(path.dirname(sock), true);
    fs.rmSync(sock, { force: true });
  }
  const tmp = `${file}.${String(process.pid)}`;
  fs.writeFileSync(tmp, JSON.stringify({ token, id }), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return { path: sock, token };
}

export function removeSecret(name: string, token: string): void {
  if (clientSecret(name) !== token) return;
  if (process.platform !== 'win32') fs.rmSync(socketPath(name), { force: true });
  fs.rmSync(secretFile(name), { force: true });
}

function clientSecret(name: string): string {
  try {
    const rec = JSON.parse(fs.readFileSync(secretFile(name), 'utf8')) as Record<string, unknown>;
    return str(rec['token']);
  } catch {
    return '';
  }
}

export function proof(token: string, role: 'server' | 'client', nonce: string): string {
  return crypto.createHmac('sha256', token).update(`${role}:${nonce}`).digest('hex');
}

export function sameProof(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export const nonce = (): string => crypto.randomBytes(16).toString('hex');

export function takeLock(
  file: string,
  alive: (pid: number) => boolean = pidAlive,
  now: () => number = Date.now,
): () => void {
  const mine = String(process.pid);
  const take = (): void => {
    const tmp = `${file}.${mine}.new`;
    fs.writeFileSync(tmp, mine, { mode: 0o600 });
    try {
      fs.linkSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  };
  const busy = (e?: unknown): Error => new Error('another thoth-mux server is starting', { cause: e });
  try {
    take();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    const seen = readOr(file, '');
    const holder = Number(seen);
    const age = now() - mtimeOr(file, now());
    const stale = age > STALE_LOCK_MS || (Number.isInteger(holder) && holder > 0 && !alive(holder));
    if (!stale) throw busy(e);
    const grabbed = `${file}.${mine}`;
    try {
      fs.renameSync(file, grabbed);
    } catch (err) {
      throw busy(err);
    }
    const was = readOr(grabbed, '');
    if (was !== seen) {
      try {
        fs.linkSync(grabbed, file);
      } catch {}
      fs.rmSync(grabbed, { force: true });
      throw busy();
    }
    fs.rmSync(grabbed, { force: true });
    take();
  }
  return () => {
    if (readOr(file, '') === mine) fs.rmSync(file, { force: true });
  };
}

const STALE_LOCK_MS = 10_000;

function mtimeOr(file: string, dflt: number): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return dflt;
  }
}

function readOr(file: string, dflt: string): string {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return dflt;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const MAX_LINE = 64 * 1024 * 1024;

export function readLines(sock: net.Socket, onMessage: (m: Record<string, unknown>) => void): void {
  let pending = '';
  sock.setEncoding('utf8');
  sock.on('data', (chunk: string) => {
    pending += chunk;
    if (pending.length > MAX_LINE && !pending.includes('\n')) {
      sock.destroy();
      return;
    }
    let nl = pending.indexOf('\n');
    while (nl >= 0) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      if (line.trim()) {
        let m: unknown;
        try {
          m = JSON.parse(line);
        } catch {
          sock.destroy();
          return;
        }
        if (typeof m === 'object' && m !== null) onMessage(m as Record<string, unknown>);
      }
      nl = pending.indexOf('\n');
    }
  });
}

export function send(sock: net.Socket, m: Record<string, unknown>): void {
  if (!sock.destroyed && sock.writable) sock.write(`${JSON.stringify(m)}\n`);
}
