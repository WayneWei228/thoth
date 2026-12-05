import path from 'node:path';

import * as Agents from './agents/index.ts';
import { readReports, usable, type AgentReport } from './agents/report.ts';

export interface BrainDeviceInfo {
  name?: unknown;
  online?: unknown;
  role?: unknown;
  on_ac?: unknown;
  [field: string]: unknown;
  running_sessions?: unknown;
  cpu_load?: unknown;
  cpus?: unknown;
  projects?: unknown;
}

interface DeviceProject {
  path: string;
  remote: string;
}
export interface Device {
  name: string;
  online: boolean;
  helper: boolean;
  onAc: boolean | null;
  agents: Record<string, boolean>;
  reports: AgentReport[];
  running: number;
  load: number;
  projects: DeviceProject[];
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const SAFE_NAME = /^[\p{L}\p{N} ._'’-]{1,64}$/u;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;
const safePath = (v: string): boolean => v.length <= 300 && /^[/~]/.test(v) && !CONTROL.test(v);
const safeRemote = (v: string): boolean => v.length <= 300 && !CONTROL.test(v) && !/\s/.test(v);

function agentsOf(d: BrainDeviceInfo, list: readonly AgentReport[]): Record<string, boolean> {
  if (list.length)
    return Object.fromEntries(Agents.providers().map((p) => [p.id, usable(list.find((r) => r.id === p.id))]));
  return Object.fromEntries(Agents.providers().map((p) => [p.id, d[p.id] === true]));
}

export function readDevices(list: unknown): Device[] {
  if (!Array.isArray(list)) return [];
  const out: Device[] = [];
  for (const raw of list as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue;
    const d = raw as BrainDeviceInfo;
    const name = text(d.name).trim();
    if (!SAFE_NAME.test(name)) continue;
    const cpus = num(d.cpus);
    const reports = readReports(d['agents']);
    const projects = Array.isArray(d.projects)
      ? (d.projects as unknown[]).flatMap((p) => {
          if (typeof p !== 'object' || p === null) return [];
          const q = p as { path?: unknown; remote?: unknown };
          const at = text(q.path);
          const remote = text(q.remote);
          return safePath(at) ? [{ path: at, remote: safeRemote(remote) ? remote : '' }] : [];
        })
      : [];
    out.push({
      name,
      online: d.online === true,
      helper: d.role === 'helper',
      onAc: typeof d.on_ac === 'boolean' ? d.on_ac : null,
      agents: agentsOf(d, reports),
      reports,
      running: num(d.running_sessions),
      load: cpus > 0 ? num(d.cpu_load) / cpus : 0,
      projects,
    });
  }
  return out;
}

export function withPeers(devices: readonly Device[], isPeer: (name: string) => boolean): Device[] {
  return devices.map((d) => ({ ...d, helper: isPeer(d.name) }));
}

export function remoteKey(url: string): string {
  let u = url.trim().toLowerCase();
  if (!u) return '';
  u = u.replace(/^[a-z][a-z\d+.-]*:\/\//, '');
  u = u.replace(/^[^/@]*@/, '');
  if (!url.includes('://')) u = u.replace(/^([^/:]+):(?!\d+\/)/, '$1/');
  u = u.replace(/^([^/:]+):\d+\//, '$1/');
  return u.replace(/\/+$/, '').replace(/\.git$/, '');
}

export const BUSY_WORKING = 3;
export const BUSY_LOAD = 0.9;
export const localBusy = (working: number, loadPerCpu: number): boolean =>
  working >= BUSY_WORKING || loadPerCpu >= BUSY_LOAD;

export interface PickInput {
  named: string;
  folder: string;
  remote: string;
  folderHere: boolean;
  repo: boolean;
  local: string;
  busy: boolean;
  needsSender: boolean;
  senderWhy?: string;
  agent: string;
  devices: readonly Device[];
}
type Rule = 'named' | 'sender' | 'project' | 'local' | 'idle' | 'busy';
export interface Pick {
  device: string;
  rule: Rule;
  note: string;
}

const squash = (s: string): string => s.toLowerCase().replaceAll(/[\s_\-.'’]/g, '');

export function findNamed(named: string, names: readonly string[]): string | null {
  const n = named.trim();
  if (!n) return null;
  const exact = names.find((x) => x.toLowerCase() === n.toLowerCase());
  if (exact !== undefined) return exact;
  const sq = squash(n);
  if (!sq) return null;
  const same = names.find((x) => squash(x) === sq);
  if (same !== undefined) return same;
  const part = names.filter((x) => squash(x).includes(sq));
  return part.length === 1 ? (part[0] ?? null) : null;
}

function unfit(d: Device, agent: string): string {
  if (!d.online) return 'is offline';
  if (!d.helper) return 'is not one of your other computers';
  const p = Agents.provider(agent);
  if (d.agents[p.id] !== true) return `has no ${p.name}`;
  return '';
}

function holders(i: PickInput, remotes: readonly Device[]): Device[] {
  const key = remoteKey(i.remote);
  return remotes.filter((d) =>
    d.projects.some((p) => p.path === i.folder || (key !== '' && remoteKey(p.remote) === key)),
  );
}

export function pickDevice(i: PickInput): Pick {
  const here = i.local.toLowerCase();
  const remotes = i.devices.filter((d) => d.name.toLowerCase() !== here || here === '');
  if (!remotes.some((d) => d.helper)) return { device: '', rule: 'local', note: '' };
  const notes: string[] = [];
  if (i.named.trim()) {
    const self = i.local || THIS_MAC;
    const name = findNamed(i.named, [self, ...remotes.map((d) => d.name)]);
    if (name === self && !(i.needsSender && i.folderHere))
      return { device: '', rule: 'named', note: 'You asked for this Mac.' };
    const d = name === null || name === self ? undefined : remotes.find((x) => x.name === name);
    if (d) {
      const why = unfit(d, i.agent);
      const only = holders(i, remotes);
      if (!why && !i.folderHere && only.length === 1 && only[0] === d)
        return { device: d.name, rule: 'project', note: `${path.basename(i.folder)} is only on ${d.name}.` };
      if (!why) return { device: d.name, rule: 'named', note: `You asked for ${d.name}.` };
      notes.push(`${d.name} ${why}.`);
    } else if (name !== self) notes.push(`No computer called "${i.named.trim()}".`);
  }
  if (i.needsSender && i.folderHere && !i.busy) return { device: '', rule: 'sender', note: notes.join(' ') };
  if (i.needsSender && i.folderHere) {
    const why = (i.senderWhy ?? '')
      .trim()
      .slice(0, 200)
      .replace(/[.。]+$/u, '');
    const note = why ? `This request needs this Mac: ${why}.` : 'This request needs this Mac.';
    return { device: '', rule: 'sender', note: [...notes, note].join(' ') };
  }
  const has = holders(i, remotes);
  const project = path.basename(i.folder);
  if (i.folderHere && i.repo && has.length === 0) {
    const note = i.busy ? `This Mac is busy, but ${project} is only on this Mac.` : '';
    return { device: '', rule: 'project', note: [...notes, note].filter(Boolean).join(' ') };
  }
  if (!i.folderHere && has.length === 1 && has[0]) {
    const d = has[0];
    const why = unfit(d, i.agent);
    if (!why)
      return { device: d.name, rule: 'project', note: [...notes, `${project} is only on ${d.name}.`].join(' ') };
    notes.push(`${project} is only on ${d.name}, but it ${why}.`);
  }
  if (!i.busy) return { device: '', rule: 'local', note: notes.join(' ') };
  const isProject = i.repo || has.length > 0;
  const free = (isProject ? has : remotes)
    .filter((d) => !unfit(d, i.agent) && d.onAc === true)
    .toSorted((a, b) => a.running - b.running || a.load - b.load || a.name.localeCompare(b.name));
  const best = free[0];
  if (best)
    return {
      device: best.name,
      rule: 'idle',
      note: [...notes, `This Mac is busy; ${best.name} is free (${String(best.running)} sessions).`].join(' '),
    };
  const none = isProject ? `no other computer with ${project} is free` : 'no other computer is free';
  return { device: '', rule: 'busy', note: [...notes, `This Mac is busy, but ${none}.`].join(' ') };
}

export interface Sender {
  needs: boolean;
  why: string;
}
export function senderOf(d: { needs_sender?: unknown; device_why?: unknown }): Sender {
  return { needs: d.needs_sender === true, why: typeof d.device_why === 'string' ? d.device_why : '' };
}

export const THIS_MAC = 'this Mac';

const SAFE_PROJECT = /^[\p{L}\p{N}._+-]{1,80}$/u;
const projectName = (p: DeviceProject): string => {
  const n = path.basename(p.path);
  return SAFE_PROJECT.test(n) ? n : '';
};

export function promptDevices(local: string, devices: readonly Device[]): object[] {
  const here = local.toLowerCase();
  const remotes = devices.filter((d) => d.name.toLowerCase() !== here && d.helper);
  if (!remotes.length) return [];
  return [
    { name: local || THIS_MAC, this_mac: true },
    ...remotes.map((d) => ({
      name: d.name,
      online: d.online,
      projects: [...new Set(d.projects.map(projectName).filter(Boolean))].slice(0, 30),
    })),
  ];
}

export function helperProject(name: string, devices: readonly Device[], local: string): string {
  const here = local.toLowerCase();
  const found = devices
    .filter((d) => d.helper && d.name.toLowerCase() !== here)
    .flatMap((d) => d.projects)
    .filter((p) => projectName(p) !== '' && projectName(p) === name);
  const first = found[0];
  if (!first) return '';
  const key = remoteKey(first.remote);
  return found.every((p) => p.path === first.path || (key !== '' && remoteKey(p.remote) === key)) ? first.path : '';
}

export function routeNote(p: Pick, reason: string, fallback = ''): { device: string; rule: Rule; reason: string } {
  return { device: p.device, rule: p.rule, reason: [reason, p.note, fallback].filter(Boolean).join(' ') };
}

export const localFolders = (
  sessions: readonly string[],
  recent: readonly string[],
  scanned: readonly string[],
): string[] => [...new Set([...sessions, ...recent, ...scanned])];

export function localCopy(
  folder: string,
  devices: readonly Device[],
  localFolders: readonly string[],
  remoteOf: (folder: string) => string | null,
  isMain: (folder: string) => boolean = () => false,
): string {
  const remote = devices.flatMap((d) => d.projects).find((p) => p.path === folder)?.remote ?? '';
  const key = remoteKey(remote);
  if (!key) return '';
  const copies = localFolders.filter((f) => remoteKey(remoteOf(f) ?? '') === key);
  return copies.find((f) => isMain(f)) ?? copies[0] ?? '';
}

export function inputFor(o: {
  named: string;
  folder: string;
  here: boolean;
  remoteOf: (folder: string) => string | null;
  local: string;
  busy: boolean;
  agent: string;
  devices: readonly Device[];
  needsSender?: boolean;
  senderWhy?: string;
}): PickInput {
  const remote = o.here ? o.remoteOf(o.folder) : null;
  const away = o.devices.flatMap((d) => d.projects).find((p) => p.path === o.folder)?.remote ?? '';
  return {
    named: o.named,
    folder: o.folder,
    remote: o.here ? (remote ?? '') : away,
    folderHere: o.here,
    repo: remote !== null,
    local: o.local,
    busy: o.busy,
    needsSender: o.needsSender === true,
    senderWhy: o.senderWhy ?? '',
    agent: o.agent,
    devices: o.devices,
  };
}
