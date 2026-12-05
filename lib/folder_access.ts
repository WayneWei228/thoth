import { spawn } from 'node:child_process';
import path from 'node:path';

export type FolderBlock = '' | 'EPERM' | 'EACCES' | 'TIMEOUT';
export type FolderState = FolderBlock | 'MISSING';
export const TIME_LIMIT_MS = 2000;
export const STUCK_MS = 60_000;
export const MAX_LIVE = 4;

export interface Probe {
  result: Promise<FolderState>;
  gone: Promise<void>;
}

const CHILD = `const fs=require('node:fs');fs.promises.opendir(process.argv[1]).then((d)=>d.read().finally(()=>d.close())).then(()=>process.stdout.write('ok'),(e)=>process.stdout.write(String((e&&e.code)||'')));`;

export function childProbe(folder: string, ms: number): Probe {
  const child = spawn(process.execPath, ['-e', CHILD, folder], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d: string) => {
    out += d;
  });
  const gone = new Promise<void>((resolve) => {
    child.on('close', () => {
      resolve();
    });
    child.on('error', () => {
      resolve();
    });
  });
  const result = new Promise<FolderState>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve('TIMEOUT');
    }, ms);
    void gone.then(() => {
      clearTimeout(timer);
      if (out === 'EPERM' || out === 'EACCES') resolve(out);
      else resolve(out === 'ENOENT' || out === 'ENOTDIR' ? 'MISSING' : '');
    });
  });
  return { result, gone };
}

type Options = { ms?: number; stuckMs?: number; maxLive?: number };
type ProbeFn = (f: string, ms: number) => Probe;
type StateCheck = (folder: string, probe?: ProbeFn, opts?: Options) => Promise<FolderState>;
type Check = (folder: string, probe?: ProbeFn, opts?: Options) => Promise<FolderBlock>;

export function volumeKey(folder: string): string {
  return folder.split('/').slice(0, 3).join('/');
}

export function folderChecker(): StateCheck {
  const waiting = new Map<string, { result: Promise<FolderState>; since: number }>();
  const stuck = new Map<string, number>();
  return async (folder, probe = childProbe, { ms = TIME_LIMIT_MS, stuckMs = STUCK_MS, maxLive = MAX_LIVE } = {}) => {
    if (!folder) return '';
    let entry = waiting.get(folder);
    if (entry !== undefined && Date.now() - entry.since > stuckMs) {
      waiting.delete(folder);
      entry = undefined;
    }
    if (entry === undefined) {
      const vol = volumeKey(folder);
      if ((stuck.get(vol) ?? 0) >= maxLive) return 'TIMEOUT';
      const p = probe(folder, ms);
      const own = { result: p.result, since: Date.now() };
      waiting.set(folder, own);
      let ended = false,
        counted = false;
      void p.result.then((r) => {
        if (r === 'TIMEOUT' && !ended) {
          counted = true;
          stuck.set(vol, (stuck.get(vol) ?? 0) + 1);
        }
      });
      void p.gone.then(() => {
        ended = true;
        if (counted) {
          const n = (stuck.get(vol) ?? 1) - 1;
          if (n > 0) stuck.set(vol, n);
          else stuck.delete(vol);
        }
        if (waiting.get(folder) === own) waiting.delete(folder);
      });
      entry = own;
    }
    const left = ms - (Date.now() - entry.since);
    if (left <= 0) return 'TIMEOUT';
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'TIMEOUT'>((resolve) => {
      timer = setTimeout(() => {
        resolve('TIMEOUT');
      }, left);
    });
    const r = await Promise.race([entry.result, late]);
    clearTimeout(timer);
    return r;
  };
}

export const folderState: StateCheck = folderChecker();

export const folderBlock: Check = async (folder, probe, opts) => {
  const st = await folderState(folder, probe, opts);
  return st === 'MISSING' ? '' : st;
};

export function blockedText(
  folder: string,
  code: Exclude<FolderBlock, ''>,
  { platform, home, session = false }: { platform: string; home: string; session?: boolean },
): string {
  const name = path.basename(folder) || folder;
  if (code === 'TIMEOUT') {
    const late = `The folder ${name} did not answer within ${String(TIME_LIMIT_MS / 1000)} s (${folder}): a network or external disk that is gone or hangs? Connect it or wait`;
    return session
      ? `${late}, then click Start. Messages already waiting for this session start by themselves when it answers.`
      : `${late}, then try again.`;
  }
  if (platform === 'darwin' && code === 'EPERM') {
    const rel = path.relative(home, folder);
    const top = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? (rel.split(path.sep)[0] ?? '') : '';
    const where = top
      ? `System Settings > Privacy & Security > Files and Folders > Thoth > ${top} Folder`
      : 'System Settings > Privacy & Security > Files and Folders > Thoth';
    return `macOS does not let Thoth read the folder ${name}. Allow it in ${where}, then try again.`;
  }
  return `Thoth may not read the folder ${name} (${code}: permission denied; ${folder}). Give your user read access to it, then try again.`;
}

export function windowPlan({
  run,
  blocked,
  keepBlocked,
}: {
  run: boolean;
  blocked: string;
  keepBlocked: boolean;
}): { error: string } | { run: boolean; mark: string } {
  if (!run || !blocked) return { run, mark: '' };
  return keepBlocked ? { run: false, mark: blocked } : { error: blocked };
}

export function shownBlock(running: boolean, mark: string): string | undefined {
  return mark && !running ? mark : undefined;
}

export function startDecision(code: FolderBlock): 'start' | 'stop-fail-queued' | 'stop-keep-queued' {
  if (code === '') return 'start';
  return code === 'TIMEOUT' ? 'stop-keep-queued' : 'stop-fail-queued';
}
