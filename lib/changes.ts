import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { secretFile } from './media.ts';
import { gitEnv } from './remote_new.ts';
import { programPath } from './python.ts';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
export const MAX_FILES = 3000;
export const MAX_SIDE = 1024 * 1024;
export const READERS = 16;

export type Status = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied' | 'typechange';

export interface ChangedFile {
  path: string;
  oldPath?: string;
  status: Status;
  added: number | null;
  removed: number | null;
  untracked?: boolean;
}

export interface ChangeList {
  git: true;
  root: string;
  branch: string;
  base: { sha: string; ref: string };
  files: ChangedFile[];
  truncated: boolean;
  total: number;
}

export interface FileSides {
  path: string;
  oldPath?: string;
  status: Status;
  old: string | null;
  new: string | null;
  binary?: boolean;
  tooLarge?: boolean;
  hidden?: boolean;
}

export class GitError extends Error {
  readonly exit: number | null;
  constructor(message: string, exit: number | null) {
    super(message);
    this.exit = exit;
  }
}

export const gitLocaleEnv = (): NodeJS.ProcessEnv => gitEnv({ LC_ALL: 'C', LANGUAGE: 'C' });

export function gitEntryAbove(dir: string): boolean {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

export const notARepository = (message: string, exit: number | null, folder: string): boolean =>
  /not a git repository/i.test(message) || (exit === 128 && !gitEntryAbove(folder));

function run(args: readonly string[], cwd: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const git = programPath('git');
    if (git === null) {
      reject(new Error('git is not installed'));
      return;
    }
    execFile(
      git,
      ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${os.devNull}`, ...args],
      { cwd, env: gitLocaleEnv(), encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 20_000 },
      (err, stdout, stderr) => {
        if (err)
          reject(
            new GitError(
              `git ${args[0] ?? ''}: ${(stderr.toString() || err.message).trim().slice(0, 300)}`,
              typeof err.code === 'number' ? err.code : null,
            ),
          );
        else resolve(stdout);
      },
    );
  });
}
const raw = async (args: readonly string[], cwd: string): Promise<string> => (await run(args, cwd)).toString();
const text = async (args: readonly string[], cwd: string): Promise<string> => (await raw(args, cwd)).trim();
const ok = (args: readonly string[], cwd: string): Promise<boolean> =>
  run(args, cwd).then(
    () => true,
    () => false,
  );
const maybe = (args: readonly string[], cwd: string): Promise<string> => text(args, cwd).catch(() => '');

const STATUS: Record<string, Status> = {
  A: 'added',
  D: 'deleted',
  M: 'modified',
  R: 'renamed',
  C: 'copied',
  T: 'typechange',
};

export function parseNameStatus(out: string): { status: Status; path: string; oldPath?: string }[] {
  const parts = out.split('\0');
  const res: { status: Status; path: string; oldPath?: string }[] = [];
  for (let i = 0; i < parts.length;) {
    const code = parts[i] ?? '';
    if (code === '') {
      i++;
      continue;
    }
    const status = STATUS[code[0] ?? ''] ?? 'modified';
    if (status === 'renamed' || status === 'copied') {
      res.push({ status, oldPath: parts[i + 1] ?? '', path: parts[i + 2] ?? '' });
      i += 3;
    } else {
      res.push({ status, path: parts[i + 1] ?? '' });
      i += 2;
    }
  }
  return res;
}

export function parseNumstat(out: string): Map<string, { added: number | null; removed: number | null }> {
  const parts = out.split('\0');
  const res = new Map<string, { added: number | null; removed: number | null }>();
  for (let i = 0; i < parts.length;) {
    const rec = parts[i] ?? '';
    if (rec === '') {
      i++;
      continue;
    }
    const [a = '-', r = '-', p = ''] = rec.split('\t');
    const counts = { added: a === '-' ? null : Number(a), removed: r === '-' ? null : Number(r) };
    if (p === '') {
      res.set(parts[i + 2] ?? '', counts);
      i += 3;
    } else {
      res.set(p, counts);
      i++;
    }
  }
  return res;
}

const isBinary = (b: Buffer): boolean => b.subarray(0, 8000).includes(0);

async function baseOf(root: string): Promise<{ sha: string; ref: string }> {
  const head = await maybe(['rev-parse', '--verify', '-q', 'HEAD'], root);
  if (head === '') return { sha: EMPTY_TREE, ref: '' };
  const remoteHead = await maybe(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], root);
  const name = remoteHead.startsWith('origin/') ? remoteHead.slice('origin/'.length) : '';
  const candidates = name ? [name, `origin/${name}`] : ['main', 'master', 'origin/main', 'origin/master'];
  let best = null as { sha: string; ref: string } | null;
  for (const ref of candidates) {
    const sha = await maybe(['merge-base', 'HEAD', ref], root);
    if (sha === '') continue;
    const newer = best === null || (await ok(['merge-base', '--is-ancestor', best.sha, sha], root));
    if (newer && sha !== best?.sha) best = { sha, ref };
  }
  if (best !== null) return { sha: best.sha, ref: best.sha === head ? '' : best.ref };
  return { sha: head, ref: '' };
}

export async function repoRoot(folder: string): Promise<string | null> {
  if (!folder || !fs.existsSync(folder)) return null;
  const top = await maybe(['rev-parse', '--show-toplevel'], folder);
  return top === '' ? null : top;
}

export interface NoChanges {
  git: false;
  why?: string;
}

export interface Scope {
  onlyFolder?: boolean;
}

const NOTHING = '\0';

function folderPrefix(root: string, folder: string): string {
  let real: string;
  try {
    real = fs.realpathSync.native(folder);
  } catch {
    return NOTHING;
  }
  const rel = path.relative(root, real).split(path.sep).join('/');
  return rel === '..' || rel.startsWith('../') || path.isAbsolute(rel) ? NOTHING : rel;
}

const under = (prefix: string, p: string | undefined): boolean =>
  p === undefined || prefix === '' || p.startsWith(prefix + '/');

async function changedPaths(
  folder: string,
  home: string,
  scope: Scope = {},
): Promise<
  NoChanges | { root: string; base: { sha: string; ref: string }; files: ChangedFile[]; untracked: string[] }
> {
  const root = await repoRoot(folder);
  if (root === null) return { git: false };
  if (home !== '' && (root === home || home.startsWith(root + path.sep)))
    return { git: false, why: 'The folder is in a git repository of the home folder' };
  const base = await baseOf(root);
  const [names, untrackedOut] = await Promise.all([
    raw(diffArgs('--name-status', base.sha), root),
    raw(['ls-files', '--others', '--exclude-standard', '-z'], root),
  ]);
  const prefix = scope.onlyFolder === true ? folderPrefix(root, folder) : '';
  const files: ChangedFile[] = parseNameStatus(names)
    .flatMap((f) => inFolder(prefix, f))
    .map((f) => ({ ...f, added: null, removed: null }));
  const untracked = untrackedOut.split('\0').filter((p) => p !== '' && under(prefix, p));
  return { root, base, files, untracked };
}

type Named = ReturnType<typeof parseNameStatus>[number];

function inFolder(prefix: string, f: Named): Named[] {
  const nowIn = under(prefix, f.path);
  if (f.oldPath === undefined) return nowIn ? [f] : [];
  const wasIn = under(prefix, f.oldPath);
  if (nowIn && wasIn) return [f];
  if (nowIn) return [{ status: 'added', path: f.path }];
  if (wasIn && f.status === 'renamed') return [{ status: 'deleted', path: f.oldPath }];
  return [];
}

const diffArgs = (kind: string, sha: string): string[] => [
  'diff',
  kind,
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '-M',
  '-z',
  sha,
  '--',
];

function withUntracked(files: ChangedFile[], untracked: readonly string[]): ChangedFile[] {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const out = [...files];
  for (const p of untracked) {
    const known = byPath.get(p);
    if (known?.status === 'deleted') Object.assign(known, { status: 'modified', added: null, removed: null });
    else if (known === undefined) out.push({ path: p, status: 'added', untracked: true, added: null, removed: 0 });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export async function changedSet(
  folder: string,
  home: string = os.homedir(),
  scope: Scope = {},
): Promise<{ root: string; paths: Set<string> } | null> {
  const c = await changedPaths(folder, home, scope);
  if ('git' in c) return null;
  return { root: c.root, paths: new Set(withUntracked(c.files, c.untracked).map((f) => f.path)) };
}

export async function isIgnored(root: string, rel: string): Promise<boolean> {
  try {
    await run(['check-ignore', '-q', '--', `./${rel}`], root);
    return true;
  } catch (error) {
    return !(error instanceof GitError && error.exit === 1);
  }
}

export async function repoRootStrict(folder: string): Promise<string | null | false> {
  try {
    const top = (await run(['rev-parse', '--show-toplevel'], folder)).toString().trim();
    return top === '' ? false : top;
  } catch (error) {
    if (!(error instanceof GitError)) return false;
    return notARepository(error.message, error.exit, folder) ? null : false;
  }
}

export async function listChanges(
  folder: string,
  home: string = os.homedir(),
  scope: Scope = {},
): Promise<ChangeList | NoChanges> {
  const c = await changedPaths(folder, home, scope);
  if ('git' in c) return c;
  const [nums, branch] = await Promise.all([
    raw(diffArgs('--numstat', c.base.sha), c.root),
    maybe(['rev-parse', '--abbrev-ref', 'HEAD'], c.root),
  ]);
  const counts = parseNumstat(nums);
  for (const f of c.files) Object.assign(f, counts.get(f.path) ?? {});
  const all = withUntracked(c.files, c.untracked);
  const files = all.slice(0, MAX_FILES);
  const queue = files.filter((f) => f.untracked === true);
  await Promise.all(
    Array.from({ length: Math.min(READERS, queue.length) }, async () => {
      for (let f = queue.shift(); f !== undefined; f = queue.shift())
        f.added = await newFileLines(path.join(c.root, f.path));
    }),
  );
  return { git: true, root: c.root, branch, base: c.base, files, truncated: all.length > MAX_FILES, total: all.length };
}

async function newFileLines(abs: string): Promise<number | null> {
  const b = await readNow(abs);
  if (b === null || b === 'large' || isBinary(b)) return null;
  const s = b.toString('utf8');
  return s === '' ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0);
}

async function readNow(abs: string): Promise<Buffer | 'large' | null> {
  try {
    const st = await fs.promises.lstat(abs);
    if (st.isSymbolicLink()) return Buffer.from(await fs.promises.readlink(abs));
    if (!st.isFile()) return null;
    if (st.size > MAX_SIDE) return 'large';
    return await fs.promises.readFile(abs);
  } catch {
    return null;
  }
}

async function readBase(root: string, sha: string, p: string): Promise<Buffer | 'large' | null> {
  const spec = `${sha}:${p}`;
  if ((await maybe(['cat-file', '-t', spec], root)) !== 'blob') return null;
  const size = Number(await maybe(['cat-file', '-s', spec], root));
  if (!Number.isFinite(size)) return null;
  if (size > MAX_SIDE) return 'large';
  return run(['cat-file', 'blob', spec], root);
}

export async function fileSides(
  folder: string,
  p: string,
  home: string = os.homedir(),
  scope: Scope = {},
): Promise<FileSides | { error: string; code: number }> {
  const c = await changedPaths(folder, home, scope);
  if ('git' in c) return { error: c.why ?? 'Not a git repository', code: 404 };
  const f = withUntracked(c.files, c.untracked).find((x) => x.path === p);
  if (!f) return { error: 'No such changed file', code: 404 };
  const head: Omit<FileSides, 'old' | 'new'> = {
    path: f.path,
    status: f.status,
    ...(f.oldPath === undefined ? {} : { oldPath: f.oldPath }),
  };
  const abs = (q: string): string => path.join(c.root, q);
  if (secretFile(abs(f.path), home) || (f.oldPath !== undefined && secretFile(abs(f.oldPath), home)))
    return { ...head, old: null, new: null, hidden: true };
  const [oldB, newB] = await Promise.all([
    f.status === 'added' ? null : readBase(c.root, c.base.sha, f.oldPath ?? f.path),
    f.status === 'deleted' ? null : readNow(abs(f.path)),
  ]);
  if (oldB === 'large' || newB === 'large') return { ...head, old: null, new: null, tooLarge: true };
  if ((oldB && isBinary(oldB)) || (newB && isBinary(newB))) return { ...head, old: null, new: null, binary: true };
  return { ...head, old: oldB ? oldB.toString('utf8') : null, new: newB ? newB.toString('utf8') : null };
}

export interface RequestHeaders {
  host?: string | undefined;
  origin?: string | undefined;
  'sec-fetch-site'?: string | string[] | undefined;
}
export function requestAllowed(h: RequestHeaders, port: number): boolean {
  const own = [`127.0.0.1:${String(port)}`, `localhost:${String(port)}`];
  if (h.host === undefined || !own.includes(h.host)) return false;
  if (h.origin !== undefined && h.origin !== '' && !own.some((o) => h.origin === `http://${o}`)) return false;
  return h['sec-fetch-site'] !== 'cross-site';
}
