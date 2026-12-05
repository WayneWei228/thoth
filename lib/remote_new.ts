import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import * as Agents from './agents/index.ts';
import { keepAside } from './keep_aside.ts';
import type { Project } from './heartbeat.ts';
import { programPath } from './python.ts';

export const MAX_BUNDLE = 20 * 1024 * 1024;
export const MAX_BODY = Math.ceil((MAX_BUNDLE * 4) / 3) + 256 * 1024;
const MAX_TEXT = 100_000;

const SECRET = /^[\w-]{32,128}$/;

export function loadSecret(home: string, file: 'peer-secret' | 'peer-token' = 'peer-secret'): string {
  const p = path.join(home, file);
  try {
    const s = fs.readFileSync(p, 'utf8').trim();
    if (SECRET.test(s)) return s;
  } catch {}
  const s = crypto.randomBytes(32).toString('base64url');
  fs.mkdirSync(home, { recursive: true });
  keepAside(p);
  const tmp = `${p}.${String(process.pid)}.tmp`;
  fs.writeFileSync(tmp, s + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, p);
  return s;
}

export const withSecret = (link: string, secret: string): string => `${link}&peer=${encodeURIComponent(secret)}`;

export function checkSecret(given: unknown, secret: string): boolean {
  if (typeof given !== 'string' || !SECRET.test(given) || !SECRET.test(secret)) return false;
  const a = crypto.createHash('sha256').update(given).digest(),
    b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

export const ownerOnlyAction = (name: string): boolean => /^(setup|device)[A-Z]/.test(name);

export function normRemote(url: string): string {
  let u = url.trim().toLowerCase();
  const scheme = /^[a-z][a-z\d+.-]*:\/\//.exec(u);
  if (scheme) u = u.slice(scheme[0].length);
  u = u.replace(/^[^/@]*@/, '');
  u = scheme ? u.replace(/^([^/:]+):\d+\//, '$1/') : u.replace(/^([^/:]+):/, '$1/');
  return u
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '');
}

export function validRemote(url: string): boolean {
  if (url.length > 500 || /[\s\\]/.test(url) || url.startsWith('-') || url.includes('::')) return false;
  if (/^(https|ssh):\/\/[\w.@:%-]+\/[\w./~%-]+$/i.test(url)) return true;
  return /^[\w.-]+@[\w.-]+:[\w./~-]+$/.test(url) && !url.includes('..');
}

export function sendableRemote(url: string): string {
  let u = url.trim().replace(/[?#].*$/, '');
  if (/^https:\/\//i.test(u)) u = u.replace(/^(https:\/\/)[^/]*@/i, '$1');
  else u = u.replace(/^(ssh:\/\/[^/:@]+):[^/@]*@/i, '$1@');
  return validRemote(u) ? u : '';
}

export function findLocal(projects: readonly Project[], remote: string): string | null {
  const want = normRemote(remote);
  if (!want) return null;
  return projects.find((p) => p.remote !== '' && normRemote(p.remote) === want)?.path ?? null;
}

export const isInside = (p: string, root: string): boolean => {
  const r = path.relative(root, p);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};

export const ownProjects = (projects: readonly Project[], workRoot: string): Project[] =>
  projects.filter((p) => !isInside(p.path, workRoot));

export function safeSub(sub: string): string {
  const s = sub.replaceAll('\\', '/').replace(/\/+$/, '');
  if (s === '' || s.length > 300 || s.includes('\0') || path.isAbsolute(s)) return '';
  const parts = s.split('/');
  if (parts.some((x) => x === '' || x === '.' || x === '..' || x.toLowerCase() === '.git')) return '';
  return parts.join('/');
}

export function startFolder(folder: string, sub: string): string {
  const s = safeSub(sub);
  if (!s) return folder;
  const want = path.join(folder, s);
  try {
    const real = fs.realpathSync(want);
    if (fs.statSync(real).isDirectory() && isInside(real, fs.realpathSync(folder))) return want;
  } catch {}
  return folder;
}

export interface PeerNewRequest {
  name: string;
  agent: string;
  text: string;
  remote: string;
  commit: string;
  branch: string;
  dirty: number;
  bundle: Buffer | null;
  requestId: string;
  sub: string;
  scratch: boolean;
}

export const REQUEST_ID = /^[\da-f]{16}$/;
export const newRequestId = (): string => crypto.randomBytes(8).toString('hex');

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function parseRequest(j: Record<string, unknown>): PeerNewRequest {
  const agent = str(j['agent']) || Agents.defaultProvider().id;
  if (!Agents.isAgent(agent)) throw new Error('Unknown agent');
  const text = str(j['text']);
  if (text.length > MAX_TEXT) throw new Error('The request is too long');
  const scratch = j['scratch'] === true;
  const remote = scratch ? '' : str(j['remote']);
  if (remote !== '' && !validRemote(remote)) throw new Error('This git remote cannot be used on the other computer');
  const commit = str(j['commit']);
  if (commit !== '' && !/^[\da-f]{40}$/.test(commit)) throw new Error('Bad commit');
  const b64 = scratch ? '' : str(j['bundle']);
  if (b64.length > MAX_BODY || (b64 !== '' && !/^[A-Za-z\d+/]+={0,2}$/.test(b64))) throw new Error('Bad bundle');
  const bundle = b64 === '' ? null : Buffer.from(b64, 'base64');
  if (bundle && bundle.length > MAX_BUNDLE) throw new Error('The project is too large to send without a git remote');
  if (!scratch && !bundle && remote === '') throw new Error('No code: neither a git remote nor a bundle');
  const dirty = Number(j['dirty']);
  const requestId = str(j['requestId']);
  if (!REQUEST_ID.test(requestId)) throw new Error('Bad request id');
  return {
    requestId,
    sub: safeSub(str(j['sub'])),
    name: str(j['name']).slice(0, 30),
    agent,
    text,
    remote,
    commit,
    branch: str(j['branch']).slice(0, 100),
    dirty: Number.isInteger(dirty) && dirty > 0 ? dirty : 0,
    bundle,
    scratch,
  };
}

export function folderName(remote: string, name: string): string {
  const base = remote ? (normRemote(remote).split('/').pop() ?? '') : name;
  const safe = base
    .replaceAll(/[^\p{L}\p{N}_.-]/gu, '_')
    .replace(/^\.+/, '')
    .slice(0, 60);
  return safe || 'project';
}

const GIT_LOCAL_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
  'GIT_NAMESPACE',
  'GIT_CEILING_DIRECTORIES',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
];
export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of GIT_LOCAL_VARS) Reflect.deleteProperty(e, k);
  return { ...e, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes', ...extra };
}

export interface GitOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal | undefined;
}
export function git(args: readonly string[], { cwd, env = gitEnv(), signal }: GitOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new Error('cancelled'));
      return;
    }
    const exe = programPath('git');
    if (exe === null) {
      reject(new Error('git is not installed'));
      return;
    }
    execFile(exe, args, { cwd, env, signal, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (signal?.aborted === true) reject(new Error('cancelled'));
      else if (err) reject(new Error(`git ${args[0] ?? ''}: ${(stderr || err.message).trim().slice(0, 300)}`));
      else resolve(stdout.trim());
    });
  });
}
const gitOk = (args: readonly string[], o: GitOptions): Promise<boolean> =>
  git(args, o).then(
    () => true,
    () => false,
  );

export interface Source {
  root: string;
  sub: string;
  remote: string;
  commit: string;
  branch: string;
  dirty: number;
}

export async function sourceInfo(folder: string, signal?: AbortSignal): Promise<Source> {
  const root = await git(['rev-parse', '--show-toplevel'], { cwd: folder, signal }).catch(() => '');
  signal?.throwIfAborted();
  if (!root) throw new Error('The folder is not a git repository: only git projects can start on another computer');
  const o = { cwd: root, signal };
  const remotes = (await git(['remote'], o).catch(() => '')).split('\n').filter(Boolean);
  const name = remotes.includes('origin') ? 'origin' : (remotes[0] ?? '');
  const remote = name ? sendableRemote(await git(['remote', 'get-url', name], o).catch(() => '')) : '';
  const commit = await git(['rev-parse', '--verify', '-q', 'HEAD'], o).catch(() => '');
  const branch = await git(['branch', '--show-current'], o).catch(() => '');
  const status = await git(['status', '--porcelain'], o).catch(() => '');
  signal?.throwIfAborted();
  let sub = '';
  try {
    sub = safeSub(path.relative(fs.realpathSync(root), fs.realpathSync(folder)).split(path.sep).join('/'));
  } catch {}
  return { root, sub, remote, commit, branch, dirty: status ? status.split('\n').length : 0 };
}

export const helperSource = (remote: string): Source => ({
  root: '',
  sub: '',
  remote,
  commit: '',
  branch: '',
  dirty: 0,
});

export function peerNewBody(o: {
  requestId: string;
  name: string;
  agent: string;
  text: string;
  from: string;
  src: Source | null;
  bundle: string;
}): Record<string, unknown> {
  const head = { requestId: o.requestId, name: o.name, agent: o.agent, text: o.text, from: o.from };
  if (!o.src) return { ...head, scratch: true };
  const { remote, commit, branch, dirty, sub } = o.src;
  return { ...head, remote, commit, branch, dirty, sub, bundle: o.bundle };
}

export async function remoteSource(folder: string, signal?: AbortSignal): Promise<Source | null> {
  if (!folder) return null;
  const root = await git(['rev-parse', '--show-toplevel'], { cwd: folder, signal }).catch(() => '');
  signal?.throwIfAborted();
  return root ? sourceInfo(folder, signal) : null;
}

export async function snapshotBundle(root: string, id: string, tmpDir: string, signal?: AbortSignal): Promise<Buffer> {
  if (!/^[\da-f]{8,32}$/.test(id)) throw new Error('bad id');
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(tmpDir, 0o700);
  const index = path.join(tmpDir, `index-${id}`),
    file = path.join(tmpDir, `bundle-${id}`),
    ref = `refs/thoth/remote-new/${id}`;
  const env = gitEnv({
    GIT_INDEX_FILE: index,
    GIT_AUTHOR_NAME: 'thoth',
    GIT_AUTHOR_EMAIL: 'thoth@localhost',
    GIT_COMMITTER_NAME: 'thoth',
    GIT_COMMITTER_EMAIL: 'thoth@localhost',
  });
  const o = { cwd: root, env, signal };
  try {
    const head = await git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root }).catch(() => '');
    if (head) await git(['read-tree', 'HEAD'], o);
    await git(['add', '-A'], o);
    const tree = await git(['write-tree'], o);
    const commit = await git(
      ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'thoth: snapshot for a helper'],
      o,
    );
    await git(['update-ref', ref, commit], { cwd: root, signal });
    await git(['bundle', 'create', '-q', file, ref], { cwd: root, signal });
    const data = fs.readFileSync(file);
    if (data.length > MAX_BUNDLE) throw new Error('The project is too large to send without a git remote (20 MB)');
    return data;
  } finally {
    await git(['update-ref', '-d', ref], { cwd: root }).catch(() => '');
    for (const p of [index, file]) fs.rmSync(p, { force: true });
  }
}

export interface Prepared {
  folder: string;
  start: string;
  branch: string;
  from: 'worktree' | 'clone' | 'bundle' | 'scratch';
  commit: string;
  note: string;
}

export interface PrepareOptions {
  workRoot: string;
  projects: readonly Project[];
  req: PeerNewRequest;
  id?: string | undefined;
  gitConfig?: readonly string[];
  signal?: AbortSignal | undefined;
}

const NET_ONLY = ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.ssh.allow=always'];

export async function prepare({
  workRoot,
  projects,
  req,
  id: idIn,
  gitConfig = [],
  signal,
}: PrepareOptions): Promise<Prepared> {
  const p = await prepareCode({ workRoot, projects, req, id: idIn, gitConfig, signal });
  const start = startFolder(p.folder, req.sub);
  const note = req.sub && start === p.folder ? `${p.note}; the subfolder ${req.sub} is not in it` : p.note;
  return { ...p, start, note };
}

async function prepareCode({
  workRoot,
  projects,
  req,
  id: idIn,
  gitConfig = [],
  signal,
}: PrepareOptions): Promise<Omit<Prepared, 'start'>> {
  const id = idIn ?? crypto.randomBytes(4).toString('hex');
  if (!/^[\da-f]{8}$/.test(id)) throw new Error('bad id');
  const base = path.join(workRoot, id);
  const folder = path.join(base, folderName(req.remote, req.name));
  const branch = `thoth/${id}`;
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const net = [...NET_ONLY, ...gitConfig];
  let addedTo = '';
  const short = req.commit.slice(0, 8);
  const has = (cwd: string, rev: string): Promise<boolean> =>
    gitOk(['cat-file', '-e', `${rev}^{commit}`], { cwd, signal });
  const run = (args: readonly string[], cwd: string): Promise<string> => git(args, { cwd, signal });
  try {
    if (req.scratch) {
      fs.mkdirSync(folder);
      signal?.throwIfAborted();
      return { folder, branch: '', from: 'scratch', commit: '', note: 'an empty folder: no code was sent' };
    }
    if (req.bundle) {
      const file = path.join(base, 'code.bundle');
      fs.writeFileSync(file, req.bundle, { mode: 0o600 });
      fs.mkdirSync(folder);
      await run(['init', '-q'], folder);
      const heads = await run(['bundle', 'list-heads', file], folder);
      const ref = /^[\da-f]{40} (refs\/[\w./-]+)$/m.exec(heads)?.[1] ?? '';
      if (ref === '') throw new Error('The bundle has no branch');
      await run(['fetch', '-q', file, `${ref}:refs/heads/${branch}`], folder);
      await run(['checkout', '-q', branch], folder);
      fs.rmSync(file, { force: true });
      const commit = await run(['rev-parse', 'HEAD'], folder);
      signal?.throwIfAborted();
      return {
        folder,
        branch,
        from: 'bundle',
        commit,
        note: 'a copy of the folder on the computer that started it, with its uncommitted work',
      };
    }
    const local = findLocal(ownProjects(projects, workRoot), req.remote);
    if (local !== null) {
      let start = req.commit;
      let note = `a new worktree of ${local}`;
      if (req.commit && !(await has(local, req.commit))) {
        const remotes = (await run(['remote'], local).catch(() => '')).split('\n').filter(Boolean);
        for (const r of remotes) {
          const url = await run(['remote', 'get-url', r], local).catch(() => '');
          if (normRemote(url) === normRemote(req.remote) || r === 'origin')
            await run([...net, 'fetch', '-q', r], local).catch(() => '');
          if (await has(local, req.commit)) break;
        }
      }
      if (!req.commit || !(await has(local, req.commit))) {
        start = (await has(local, 'origin/HEAD')) ? 'origin/HEAD' : 'HEAD';
        if (req.commit)
          note += `; the commit ${short} of the computer that started it is not here, so it starts from ${start}`;
      }
      addedTo = local;
      await run(['worktree', 'add', '-q', '-b', branch, folder, start], local);
      const commit = await run(['rev-parse', 'HEAD'], folder);
      signal?.throwIfAborted();
      return { folder, branch, from: 'worktree', commit, note };
    }
    await run([...net, 'clone', '-q', '--', req.remote, folder], base);
    let note = `a new clone of ${req.remote}`;
    const at = req.commit && (await has(folder, req.commit)) ? req.commit : '';
    if (req.commit && !at)
      note += `; the commit ${short} of the computer that started it is not on the remote, so it starts from the remote's default branch`;
    await run(['checkout', '-q', '-b', branch, ...(at ? [at] : [])], folder);
    const commit = await run(['rev-parse', 'HEAD'], folder);
    signal?.throwIfAborted();
    return { folder, branch, from: 'clone', commit, note };
  } catch (e) {
    if (addedTo) {
      await git(['worktree', 'remove', '--force', folder], { cwd: addedTo }).catch(() => '');
      await git(['worktree', 'prune'], { cwd: addedTo }).catch(() => '');
      await git(['branch', '-D', branch], { cwd: addedTo }).catch(() => '');
    }
    fs.rmSync(base, { recursive: true, force: true });
    throw e;
  }
}

export function sessionMessage(p: Prepared, req: PeerNewRequest, from: string): string {
  const lines = [
    p.from === 'scratch'
      ? `[Thoth] This session was started from ${from || 'another of your computers'} on this computer, in ${p.start} (${p.note}).`
      : `[Thoth] This session was started from ${from || 'another of your computers'} on this computer, in ${p.start}, branch ${p.branch} (${p.note}). Commit your work on this branch.`,
  ];
  if (req.dirty > 0 && p.from !== 'bundle' && p.from !== 'scratch')
    lines.push(
      `The computer that started it had uncommitted changes in ${String(req.dirty)} file(s) there; they are not in this folder.`,
    );
  return req.text ? `${lines.join(' ')}\n\n${req.text}` : '';
}

export type JobState = 'preparing' | 'failed' | 'done' | 'cancelled';
export interface Job {
  requestId: string;
  name: string;
  agent: string;
  state: JobState;
  error: string;
  windowId: string;
  at: number;
  abort: AbortController;
}
export interface Jobs {
  get: (requestId: string) => Job | undefined;
  start: (
    requestId: string,
    info: { name: string; agent: string },
    work: (signal: AbortSignal) => Promise<string>,
  ) => { job: Job; fresh: boolean };
  cancel: (requestId: string) => boolean;
  rows: () => Job[];
  requestOf: (windowId: string) => string;
  restore: (job: Omit<Job, 'abort'>) => void;
}

const MAX_JOBS = 200;

export function createJobs(onChange: () => void = () => undefined): Jobs {
  const jobs = new Map<string, Job>();
  return {
    get: (id) => jobs.get(id),
    start(requestId, info, work) {
      if (!REQUEST_ID.test(requestId)) throw new Error('Bad request id');
      const old = jobs.get(requestId);
      if (old) return { job: old, fresh: false };
      const job: Job = {
        requestId,
        name: info.name,
        agent: info.agent,
        state: 'preparing',
        error: '',
        windowId: '',
        at: Date.now(),
        abort: new AbortController(),
      };
      jobs.set(requestId, job);
      for (const [k, j] of jobs) {
        if (jobs.size <= MAX_JOBS) break;
        if (j.state !== 'preparing') jobs.delete(k);
      }
      void work(job.abort.signal).then(
        (windowId) => {
          if (job.abort.signal.aborted) return;
          job.state = 'done';
          job.windowId = windowId;
          onChange();
        },
        (e: unknown) => {
          if (job.abort.signal.aborted) return;
          job.state = 'failed';
          job.error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
          onChange();
        },
      );
      onChange();
      return { job, fresh: true };
    },
    cancel(requestId) {
      const job = jobs.get(requestId);
      if (!job || (job.state !== 'preparing' && job.state !== 'failed')) return false;
      job.state = 'cancelled';
      job.abort.abort();
      onChange();
      return true;
    },
    rows: () => [...jobs.values()].filter((j) => j.state === 'preparing' || j.state === 'failed'),
    requestOf: (windowId) =>
      [...jobs.values()].find((j) => j.state === 'done' && j.windowId === windowId)?.requestId ?? '',
    restore(saved) {
      if (!REQUEST_ID.test(saved.requestId) || jobs.has(saved.requestId)) return;
      jobs.set(saved.requestId, { ...saved, abort: new AbortController() });
    },
  };
}

export interface SavedJob {
  requestId: string;
  device: string;
  name: string;
  agent: string;
  state: JobState;
  error: string;
  windowId: string;
  at: number;
  seen: boolean;
}

export const restartedError = (device: string): string =>
  `Thoth restarted before the session started on ${device}; close this row and start it again`;

export function pendingList(jobs: Jobs, device: ReadonlyMap<string, string>, seen: ReadonlySet<string>): SavedJob[] {
  const out: SavedJob[] = [];
  for (const [requestId, d] of device) {
    const j = jobs.get(requestId);
    if (!j) continue;
    const { name, agent, state, error, windowId, at } = j;
    out.push({ requestId, device: d, name, agent, state, error, windowId, at, seen: seen.has(requestId) });
  }
  return out.slice(-MAX_JOBS);
}

export function savePending(file: string, list: readonly SavedJob[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

const STATES: readonly string[] = ['preparing', 'failed', 'done', 'cancelled'];

export function loadPending(file: string): SavedJob[] {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: SavedJob[] = [];
  for (const v of raw.slice(-MAX_JOBS) as unknown[]) {
    if (typeof v !== 'object' || v === null) continue;
    const o = v as Record<string, unknown>;
    const requestId = str(o['requestId']),
      device = str(o['device']),
      state = str(o['state']);
    if (!REQUEST_ID.test(requestId) || !device || !STATES.includes(state)) continue;
    const at = Number(o['at']);
    const was = state as JobState;
    out.push({
      requestId,
      device,
      name: str(o['name']).slice(0, 30),
      agent: str(o['agent']) || 'claude',
      state: was === 'preparing' ? 'failed' : was,
      error: was === 'preparing' ? restartedError(device) : str(o['error']).slice(0, 500),
      windowId: str(o['windowId']),
      at: Number.isFinite(at) ? at : 0,
      seen: o['seen'] === true,
    });
  }
  return out;
}

export const closedHere = (o: { cancelled: boolean; seen: boolean }): boolean => o.cancelled && !o.seen;

export const rowId = (requestId: string): string => `p-${requestId}`;
export const requestOfRow = (id: string): string => /^p-([\da-f]{16})$/.exec(id)?.[1] ?? '';

export function jobRow(j: Job, folder = ''): { id: string; [key: string]: unknown } {
  return {
    id: rowId(j.requestId),
    index: 0,
    name: j.name,
    folder,
    sid: '',
    running: false,
    state: j.state,
    last: j.error,
    options: [],
    question: '',
    branch: '',
    activity: j.at,
    agent: j.agent,
  };
}

export function routeNew(o: {
  device: string;
  localDevice: string;
  fromThisMac: boolean;
  viaRemote: boolean;
  peer: { online: boolean } | undefined;
}): 'local' | 'helper' {
  if (!o.device || o.device === o.localDevice) return 'local';
  if (o.viaRemote || !o.fromThisMac)
    throw new Error('A session on another computer can be started only from this Mac’s own Thoth');
  if (!o.peer) throw new Error(`${o.device} is not one of your other computers`);
  if (!o.peer.online) throw new Error(`${o.device} does not answer now (asleep, off, or no network)`);
  return 'helper';
}

const MAX_SAVED = 200;
export type Saved = Record<string, { request: string; folder: string }>;
export function loadSaved(file: string): Saved {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (j === null || typeof j !== 'object' || Array.isArray(j)) return {};
    const out: Saved = {};
    for (const [k, v] of Object.entries(j as Record<string, unknown>)) {
      const o = v as { request?: unknown; folder?: unknown } | null;
      if (
        /^@\d{1,6}$/.test(k) &&
        typeof o?.request === 'string' &&
        REQUEST_ID.test(o.request) &&
        typeof o.folder === 'string'
      )
        out[k] = { request: o.request, folder: o.folder };
    }
    return out;
  } catch {
    return {};
  }
}
export function saveRequest(file: string, windowId: string, requestId: string, folder: string): void {
  if (!/^@\d{1,6}$/.test(windowId) || !REQUEST_ID.test(requestId) || !path.isAbsolute(folder)) return;
  const all = loadSaved(file);
  Reflect.deleteProperty(all, windowId);
  all[windowId] = { request: requestId, folder };
  const keep = Object.fromEntries(Object.entries(all).slice(-MAX_SAVED));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(keep) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}
export function savedRequest(file: string | Saved, windowId: string, folder: string): string {
  const s = (typeof file === 'string' ? loadSaved(file) : file)[windowId];
  return s && (folder === s.folder || folder.startsWith(s.folder + path.sep)) ? s.request : '';
}

export type RoutedCode = { folder: string } | { remote: string } | { fallback: string };

export function routedCode(o: {
  project: string;
  defaultFolder: string;
  isDir: (folder: string) => boolean;
  isGit: (folder: string) => boolean;
  named: boolean;
  helperRemote: string;
  device: string;
}): RoutedCode {
  if (!o.project || o.project === o.defaultFolder) return { folder: '' };
  const name = path.basename(o.project);
  if (o.isDir(o.project)) {
    if (o.isGit(o.project) || o.named) return { folder: o.project };
    return { fallback: `${name} is not a git project, so its files stay on this Mac and the session starts here.` };
  }
  const remote = sendableRemote(o.helperRemote);
  if (remote) return { remote };
  return { fallback: `${name} on ${o.device} has no git remote this panel can send, so it starts on this Mac.` };
}

export async function startRouted(o: {
  device: string;
  peer: { online: boolean } | undefined;
  ownApp: boolean;
  code: RoutedCode;
  remote: (code: { folder: string } | { remote: string }) => { id: string; requestId: string };
  local: (note: string) => Promise<void>;
}): Promise<{ where: 'helper' | 'local'; id: string; note: string }> {
  const { device, peer, code } = o;
  let note = '';
  if (device !== '') {
    if (!o.ownApp)
      note = `A session on ${device} can be started only from this Mac’s own Thoth, so it starts on this Mac.`;
    else if (!peer) note = `${device} is not connected to this panel, so it starts on this Mac.`;
    else if (!peer.online) note = `${device} does not answer now, so it starts on this Mac.`;
    else if ('fallback' in code) note = code.fallback;
    else return { where: 'helper', id: o.remote(code).id, note: '' };
  }
  await o.local(note);
  return { where: 'local', id: '', note };
}

export const sentPatch = (
  id: string,
  name: string,
): { status: 'sent'; folder: ''; target: string; targetName: string } => ({
  status: 'sent',
  folder: '',
  target: id,
  targetName: name,
});

export const routedText = (device: string, text: string): string =>
  text
    ? `[Thoth] The request below asked for a session on ${device}. This session is that session: do the task here. Do not start another session.\n\n${text}`
    : '';
