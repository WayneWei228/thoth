import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { changedSet, gitEntryAbove, isIgnored, MAX_SIDE, repoRoot, repoRootStrict } from './changes.ts';
import { sameFile, secretFile } from './media.ts';

export interface SessionFile {
  path: string;
  content?: string;
  changedPath?: string;
  binary?: true;
  tooLarge?: true;
  hidden?: true;
}

const NOT_HERE = { error: "No such file in this session's folder", code: 404 };

const realOf = (p: string): string | null => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

const isUnder = (p: string, dir: string): boolean => p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

const KEY_DIRS = new Set(['.aws', '.ssh', '.gnupg', '.kube', '.docker', '.azure', '.gcloud', 'secrets', 'credentials']);

function inGitStore(dir: string): boolean {
  for (let d = dir; ; d = path.dirname(d)) {
    const head = fs.existsSync(path.join(d, 'HEAD'));
    if (head && (fs.existsSync(path.join(d, 'objects')) || fs.existsSync(path.join(d, 'commondir')))) return true;
    if (path.dirname(d) === d) return false;
  }
}

async function outerAllows(fileRoot: string, top: string): Promise<boolean> {
  let child = fileRoot;
  for (let hops = 0; hops < 32; hops++) {
    if (child === top || isUnder(top, child)) return true;
    const up = await repoRootStrict(path.dirname(child));
    if (up === false) return false;
    if (up === null) return !gitEntryAbove(path.dirname(child));
    const parent = realOf(up) ?? up;
    if (parent === child || !isUnder(child, parent)) return false;
    if (await isIgnored(parent, path.relative(parent, child).split(path.sep).join('/'))) return false;
    child = parent;
  }
  return false;
}

function stillSame(real: string, st: fs.Stats): boolean {
  try {
    return sameFile(st, fs.statSync(real));
  } catch {
    return false;
  }
}

const inGitDir = (rel: string): boolean => rel.split('/').some((part) => part.toLowerCase() === '.git');

function readCapped(real: string, st: fs.Stats): Buffer | 'large' | 'changed' {
  let fd: number;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch {
    return 'changed';
  }
  try {
    const fst = fs.fstatSync(fd);
    if (!fst.isFile() || !sameFile(st, fst)) return 'changed';
    const buf = Buffer.alloc(Math.min(st.size, MAX_SIDE) + 1);
    let got = 0;
    for (let n = -1; n !== 0 && got < buf.length; got += n) n = fs.readSync(fd, buf, got, buf.length - got, got);
    if (got > MAX_SIDE) return 'large';
    return buf.subarray(0, Math.min(got, st.size));
  } finally {
    fs.closeSync(fd);
  }
}

export async function readSessionFile(
  folder: string,
  p: string,
  home: string = os.homedir(),
): Promise<SessionFile | { error: string; code: number }> {
  const top = realOf(folder);
  if (top === null) return { error: 'No such folder', code: 404 };
  const homeReal = home === '' ? '' : (realOf(home) ?? home);
  if (top === path.parse(top).root || (homeReal !== '' && (top === homeReal || isUnder(homeReal, top))))
    return { error: "The session's folder is the home folder or above it", code: 403 };
  const asked = path.isAbsolute(p) ? p : path.join(top, p);
  const real = realOf(asked);
  if (real === null || !isUnder(real, top)) return NOT_HERE;
  const rel = path.relative(top, real).split(path.sep).join('/');
  const sessionRoot = await repoRoot(top);
  const sessionRootReal = sessionRoot === null ? null : (realOf(sessionRoot) ?? sessionRoot);
  const fileRoot = await repoRootStrict(path.dirname(real));
  const fileRootReal = fileRoot === null || fileRoot === false ? null : (realOf(fileRoot) ?? fileRoot);
  const relTo = (root: string | null): string | null =>
    root !== null && isUnder(real, root) ? path.relative(root, real).split(path.sep).join('/') : null;
  const repoRel = relTo(sessionRootReal);
  const fileRel = relTo(fileRootReal);
  if ([rel, repoRel, fileRel].some((r) => r !== null && inGitDir(r)) || inGitStore(path.dirname(real))) return NOT_HERE;
  let st: fs.Stats;
  try {
    st = fs.statSync(real);
  } catch {
    return NOT_HERE;
  }
  if (!st.isFile()) return NOT_HERE;
  if (fileRoot === false || st.nlink > 1) return { path: rel, hidden: true };
  if (fileRoot === null && gitEntryAbove(path.dirname(real))) return { path: rel, hidden: true };
  const secretPart = rel
    .split('/')
    .slice(0, -1)
    .some((part) => KEY_DIRS.has(part.toLowerCase()));
  if (secretPart || secretFile(real, homeReal) || secretFile(asked, homeReal)) return { path: rel, hidden: true };
  if (fileRootReal !== null && fileRel !== null && (await isIgnored(fileRootReal, fileRel)))
    return { path: rel, hidden: true };
  if (fileRootReal !== null && !(await outerAllows(fileRootReal, top))) return { path: rel, hidden: true };
  if (st.size > MAX_SIDE) return { path: rel, tooLarge: true };
  const buf = readCapped(real, st);
  if (buf === 'changed') return NOT_HERE;
  if (buf === 'large') return { path: rel, tooLarge: true };
  if (realOf(asked) !== real || !stillSame(real, st)) return NOT_HERE;
  if (buf.subarray(0, 8000).includes(0)) return { path: rel, binary: true };
  const changed = repoRel === null ? null : await changedSet(top, home, { onlyFolder: true }).catch(() => null);
  const changedPath = changed?.paths.has(repoRel ?? '') === true ? (repoRel ?? undefined) : undefined;
  return { path: rel, content: buf.toString('utf8'), ...(changedPath === undefined ? {} : { changedPath }) };
}
