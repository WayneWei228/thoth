import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { secretFile } from './media.ts';
import { programPath } from './python.ts';
import { gitEnv } from './remote_new.ts';

export const MAX_PATHS = 20_000;
export const MAX_ENTRIES = 50_000;
export const WALK_MS = 15_000;
export const MAX_DEPTH = 16;
const SKIPPED_DIRS = new Set(['node_modules']);
const GITLINK = '160000';

export type FolderFiles = { files: string[]; truncated: boolean } | { error: string; code: number };
export type GitRun = (args: readonly string[], cwd: string) => Promise<string | null>;

export interface ListOptions {
  home?: string;
  max?: number;
  maxEntries?: number;
  walkMs?: number;
  now?: () => number;
  git?: GitRun;
}

export function cleanPath(p: string): string | null {
  if (p === '' || p.includes('\0') || p.endsWith('/') || p.endsWith('\\')) return null;
  const slashed = p.replaceAll('\\', '/');
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return null;
  const parts = slashed.split('/').filter((s) => s !== '' && s !== '.');
  if (parts.length === 0 || parts.includes('..')) return null;
  return parts.join('/');
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const runGit: GitRun = (args, cwd) => {
  const git = programPath('git');
  if (git === null) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      git,
      ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${os.devNull}`, ...args],
      { cwd, env: gitEnv(), encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: WALK_MS },
      (err, stdout) => {
        resolve(err ? null : stdout.toString());
      },
    );
  });
};

export function parseStaged(out: string): string[] {
  const files: string[] = [];
  for (const entry of out.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    if (entry.slice(0, tab).split(' ')[0] === GITLINK) continue;
    files.push(entry.slice(tab + 1));
  }
  return files;
}

async function gitFiles(folder: string, git: GitRun): Promise<string[] | null> {
  const [staged, others] = await Promise.all([
    git(['ls-files', '--cached', '--stage', '-z'], folder),
    git(['ls-files', '--others', '--exclude-standard', '-z'], folder),
  ]);
  if (staged === null || others === null) return null;
  const listed = [...parseStaged(staged), ...others.split('\0').filter((p) => p !== '' && !p.endsWith('/'))];
  return [...new Set(listed)].sort(byName);
}

export async function walk(
  folder: string,
  { max, maxEntries, walkMs, now }: { max: number; maxEntries: number; walkMs: number; now: () => number },
): Promise<{ paths: string[]; truncated: boolean }> {
  const out: string[] = [];
  const end = now() + walkMs;
  let entriesSeen = 0;
  let level: string[] = [''];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth >= MAX_DEPTH) return { paths: out.sort(byName), truncated: true };
    const next: string[] = [];
    for (const rel of level) {
      if (out.length > max || entriesSeen >= maxEntries || now() > end)
        return { paths: out.sort(byName), truncated: true };
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(path.join(folder, rel), { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => byName(a.name, b.name));
      for (const e of entries) {
        entriesSeen++;
        if (e.name.startsWith('.')) continue;
        const child = rel === '' ? e.name : `${rel}/${e.name}`;
        if (e.isDirectory()) {
          if (!SKIPPED_DIRS.has(e.name)) next.push(child);
        } else if (e.isFile()) out.push(child);
      }
    }
    level = next;
  }
  return { paths: out.sort(byName), truncated: false };
}

const isUnderOrSame = (inner: string, outer: string): boolean =>
  inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep);

export async function folderFiles(folder: string, o: ListOptions = {}): Promise<FolderFiles> {
  const home = o.home ?? os.homedir();
  const max = o.max ?? MAX_PATHS;
  if (!path.isAbsolute(folder)) return { error: 'No such folder', code: 404 };
  let real: string;
  try {
    real = await fs.promises.realpath(folder);
    if (!(await fs.promises.stat(real)).isDirectory()) return { error: 'No such folder', code: 404 };
  } catch {
    return { error: 'No such folder', code: 404 };
  }
  if (home !== '' && isUnderOrSame(fs.existsSync(home) ? fs.realpathSync(home) : home, real))
    return { error: 'The session runs in the home folder', code: 400 };
  let listed = await gitFiles(real, o.git ?? runGit);
  let truncated = false;
  if (listed === null) {
    const walked = await walk(real, {
      max,
      maxEntries: o.maxEntries ?? MAX_ENTRIES,
      walkMs: o.walkMs ?? WALK_MS,
      now: o.now ?? Date.now,
    });
    listed = walked.paths;
    truncated = walked.truncated;
  }
  const files: string[] = [];
  for (const p of listed) {
    const clean = cleanPath(p);
    if (clean === null || secretFile(path.join(real, clean), home)) continue;
    if (clean.split('/').some((part) => secretFile(part, home))) continue;
    if (files.length >= max) {
      truncated = true;
      break;
    }
    files.push(clean);
  }
  return { files, truncated };
}

export function sharedLister(
  list: (folder: string) => Promise<FolderFiles> = folderFiles,
): (folder: string) => Promise<FolderFiles> {
  const running = new Map<string, Promise<FolderFiles>>();
  return (folder) => {
    const have = running.get(folder);
    if (have) return have;
    const job = list(folder).finally(() => running.delete(folder));
    running.set(folder, job);
    return job;
  };
}
