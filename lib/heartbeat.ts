import fs from 'node:fs';
import path from 'node:path';

import type { AgentReport } from './agents/report.ts';
import { secureHub } from './devices.ts';

export const EVERY_MS = 30_000;
export const OLD_BRAIN_RETRY_MS = 10 * 60_000;
export const REFUSED_RETRY_MS = 60 * 60_000;

export function waitAfter(status: number): number {
  if (status === 404) return OLD_BRAIN_RETRY_MS;
  if (status === 401 || status === 403 || status === 429) return REFUSED_RETRY_MS;
  return 0;
}

export interface Pause {
  key: string;
  until: number;
}
export const paused = (p: Pause | null, key: string, now: number): boolean =>
  p !== null && p.key === key && now < p.until;

export const deviceName = (brainName: string, hostName: string): string =>
  brainName !== '' && brainName.length <= 100 ? brainName : hostName;
export const MAX_PROJECTS = 200;
export const PROJECT_SCAN_MS = 10 * 60_000;

export function rescan(last: { at: number; key: string }, folders: readonly string[], now: number): string | null {
  const key = [...new Set(folders)].toSorted().join('\n');
  return key !== last.key || now - last.at > PROJECT_SCAN_MS ? key : null;
}

export interface Project {
  path: string;
  remote: string;
}

export interface Heartbeat {
  role: 'main' | 'helper';
  on_ac: boolean | null;
  cpu_load: number;
  cpus: number;
  running_sessions: number;
  working_sessions: number;
  projects: Project[];
  claude: boolean;
  codex: boolean;
  omp: boolean;
  agy: boolean;
  opencode: boolean;
  agents: AgentReport[];
  thoth_version: string;
  thoth_commit: string;
  os: string;
  can_confirm: boolean;
  device?: string;
}

export interface HeartbeatInput {
  role: unknown;
  onAc: boolean | null;
  load: number;
  cpus: number;
  sessionStates: readonly string[];
  projects: readonly Project[];
  agents: readonly AgentReport[];
  version: string;
  commit: string;
  os: string;
  canConfirm: boolean;
}

const installed = (list: readonly AgentReport[], id: string): boolean => list.some((a) => a.id === id && a.installed);

export function build(i: HeartbeatInput): Heartbeat {
  return {
    role: i.role === 'helper' ? 'helper' : 'main',
    on_ac: i.onAc,
    cpu_load: Math.round(i.load * 100) / 100,
    cpus: i.cpus,
    running_sessions: i.sessionStates.length,
    working_sessions: i.sessionStates.filter((s) => s === 'working').length,
    projects: i.projects.slice(0, MAX_PROJECTS),
    claude: installed(i.agents, 'claude'),
    codex: installed(i.agents, 'codex'),
    omp: installed(i.agents, 'omp'),
    agy: installed(i.agents, 'agy'),
    opencode: installed(i.agents, 'opencode'),
    agents: [...i.agents],
    thoth_version: i.version,
    thoth_commit: /^[\da-f]{40}$/.test(i.commit) ? i.commit : '',
    os: i.os,
    can_confirm: i.canConfirm,
  };
}

export function acProbe(platform: string, wsl: boolean): 'pmset' | 'windows' | 'wsl' | null {
  if (platform === 'darwin') return 'pmset';
  if (platform === 'win32') return 'windows';
  return platform === 'linux' && wsl ? 'wsl' : null;
}

export function onAcPower(pmsetOut: string | null | undefined): boolean | null {
  const m = /drawing from '([^']+)'/.exec(pmsetOut ?? '');
  if (!m) return null;
  if (m[1] === 'AC Power') return true;
  if (m[1] === 'Battery Power') return false;
  return null;
}

export function safeRemote(url: string): string {
  let u = url.trim();
  if (u.length >= 2 && u.startsWith('"') && u.endsWith('"')) u = u.slice(1, -1);
  return u
    .replace(/^([a-z][a-z\d+.-]*:\/\/)[^/]*@/i, '$1')
    .replace(/^[^/:@]*:[^/]*@/, '')
    .replace(/[?#].*$/, '');
}

export function gitValue(raw: string): string {
  let out = '';
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i] ?? '';
    if (c === '\\' && i + 1 < raw.length) {
      const n = raw[++i] ?? '';
      out += n === 't' ? '\t' : n === 'n' ? '\n' : n;
    } else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === ';' || c === '#')) break;
    else out += c;
  }
  return out.trim();
}

export function remoteFromConfig(config: string): string {
  let section = '';
  const urls: Record<string, string> = {};
  const order: string[] = [];
  for (const raw of config.split('\n')) {
    const line = raw.trim();
    const sec = /^\[remote\s+"([^"]+)"\]$/.exec(line);
    if (sec) {
      section = sec[1] ?? '';
      continue;
    }
    if (line.startsWith('[')) {
      section = '';
      continue;
    }
    const kv = /^url\s*=\s*(.+)$/.exec(line);
    if (section && kv && !(section in urls)) {
      urls[section] = gitValue(kv[1] ?? '');
      order.push(section);
    }
  }
  const pick = urls['origin'] ?? (order[0] === undefined ? '' : urls[order[0]]);
  return safeRemote(pick ?? '');
}

export interface Files {
  read: (p: string) => string | null;
  isDir: (p: string) => boolean;
  list: (p: string) => string[];
}
export const realFiles: Files = {
  read: (p) => {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  },
  isDir: (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  list: (p) => {
    try {
      return fs.readdirSync(p);
    } catch {
      return [];
    }
  },
};

export function gitConfig(dir: string, f: Files): string | null {
  const dotGit = path.join(dir, '.git');
  if (f.isDir(dotGit)) return f.read(path.join(dotGit, 'config')) ?? '';
  const link = /^gitdir:\s*(.+)$/m.exec(f.read(dotGit) ?? '');
  if (!link) return null;
  const gitdir = path.resolve(dir, (link[1] ?? '').trim());
  const common = (f.read(path.join(gitdir, 'commondir')) ?? '').trim();
  return f.read(path.join(common ? path.resolve(gitdir, common) : gitdir, 'config')) ?? '';
}

export const PROJECT_ROOTS = ['code', 'Code', 'Developer', 'projects', 'Projects', 'src', 'repos', 'git', 'workspace'];

export function findProjects(home: string, sessionFolders: readonly string[], f: Files = realFiles): Project[] {
  const seen = new Map<string, string>();
  const add = (dir: string): boolean => {
    if (seen.has(dir)) return true;
    const conf = gitConfig(dir, f);
    if (conf === null) return false;
    seen.set(dir, remoteFromConfig(conf));
    return true;
  };
  for (const folder of sessionFolders) {
    let dir = path.resolve(folder);
    if (add(dir)) continue;
    dir = path.dirname(dir);
    while (dir.startsWith(home + path.sep) && !add(dir)) dir = path.dirname(dir);
  }
  const inHome = new Set(f.list(home));
  for (const root of PROJECT_ROOTS.filter((x) => inHome.has(x))) {
    const r = path.join(home, root);
    if (!f.isDir(r)) continue;
    for (const name of f.list(r).toSorted()) {
      if (seen.size >= MAX_PROJECTS) break;
      if (!name.startsWith('.') && f.isDir(path.join(r, name))) add(path.join(r, name));
    }
  }
  return [...seen]
    .map(([p, remote]) => ({ path: p, remote }))
    .toSorted((a, b) => a.path.localeCompare(b.path))
    .slice(0, MAX_PROJECTS);
}

export interface DeviceConf {
  token?: unknown;
  mode?: unknown;
  hub?: unknown;
}
export interface Target {
  url: string;
  token: string;
  device?: string;
}
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const secureUrl = secureHub;

export function target({
  identity,
  local,
  hostName,
}: {
  identity: DeviceConf | null;
  local: { url: string; token: string } | null;
  hostName: string;
}): Target | null {
  const c = identity;
  if (c && c.mode === 'cloud' && str(c.token)) {
    return secureUrl(str(c.hub)) ? { url: str(c.hub).replace(/\/+$/, ''), token: str(c.token) } : null;
  }
  if (local && local.token !== '' && secureUrl(local.url))
    return { url: local.url.replace(/\/+$/, ''), token: local.token, device: hostName };
  return null;
}
