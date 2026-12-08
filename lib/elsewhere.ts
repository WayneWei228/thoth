import fs from 'node:fs';
import path from 'node:path';

export const SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export interface ProcessRecord {
  pid: number;
  sessionId: string;
  cwd?: string;
  kind?: string;
  status?: string;
  jobId?: string | number;
  name?: string;
  agent?: string;
  [key: string]: unknown;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function readRecords(dir: string, isAlive: (pid: number) => boolean = alive): ProcessRecord[] {
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return [];
  }
  const out: ProcessRecord[] = [];
  for (const f of files) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Partial<ProcessRecord>;
      if (Number.isInteger(r.pid) && SID.test(r.sessionId ?? '') && isAlive(r.pid ?? 0)) out.push(r as ProcessRecord);
    } catch {}
  }
  return out;
}

export function outsideHolders(
  records: ProcessRecord[],
  inPanel: (pid: string) => boolean,
): Map<string, ProcessRecord> {
  const m = new Map<string, ProcessRecord>();
  for (const r of records) if (!inPanel(String(r.pid))) m.set(r.sessionId, r);
  return m;
}

export function sidOfPid(holders: ReadonlyMap<string, ProcessRecord>, agent: string, pid: number): string {
  for (const r of holders.values()) if (r.agent === agent && r.pid === pid && r['sure'] !== false) return r.sessionId;
  return '';
}

export async function adoptSid(o: {
  sid: string;
  byPid: boolean;
  agent: string;
  name: string;
  pid: number;
  holders: () => Promise<ReadonlyMap<string, ProcessRecord>>;
}): Promise<string> {
  if (o.sid !== '' || !o.byPid) return o.sid;
  const sid = sidOfPid(await o.holders(), o.agent, o.pid);
  if (sid === '')
    throw new Error(
      `No ${o.name} conversation could be told for process ${String(o.pid)}. Send it a message first, or start it with its session id (several in one folder cannot be told apart), or it is already in Thoth`,
    );
  return sid;
}

export function paneSessions(
  records: ProcessRecord[],
  parent: Map<string, string>,
  panes: Set<string>,
): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of records) {
    let p: string | undefined = String(r.pid);
    for (let i = 0; i < 30 && p !== undefined && p !== '' && p !== '1'; i++) {
      if (panes.has(p)) {
        m.set(p, r.sessionId);
        break;
      }
      p = parent.get(p);
    }
  }
  return m;
}

export function paneRunning(
  cmd: string,
  panePid: string | number,
  paneSid: Map<string, string>,
  shells: Set<string>,
  stopped: Set<string>,
): boolean {
  const pane = String(panePid);
  return !shells.has(cmd) || (paneSid.has(pane) && !stopped.has(pane));
}

function depthToPane(pid: string, parent: Map<string, string>, panes: Set<string>): number {
  let p: string | undefined = pid;
  for (let i = 0; i < 30 && p !== undefined && p !== '' && p !== '1'; i++) {
    if (panes.has(p)) return i;
    p = parent.get(p);
  }
  return -1;
}

export function stoppedAgents(
  records: ProcessRecord[],
  parent: Map<string, string>,
  panes: Set<string>,
  stopped: (pid: string) => boolean,
): Map<string, { pid: string; sid: string }> {
  const live = paneSessions(
    records.filter((r) => !stopped(String(r.pid))),
    parent,
    panes,
  );
  const best = new Map<string, { pid: string; sid: string; depth: number }>();
  for (const r of records) {
    const pid = String(r.pid);
    if (!stopped(pid)) continue;
    const depth = depthToPane(pid, parent, panes);
    if (depth < 0) continue;
    for (const pane of paneSessions([r], parent, panes).keys()) {
      const had = best.get(pane);
      if (!live.has(pane) && (!had || depth < had.depth)) best.set(pane, { pid, sid: r.sessionId, depth });
    }
  }
  return new Map([...best].map(([pane, { pid, sid }]) => [pane, { pid, sid }]));
}

export function isBlocked(
  { running, sid }: { running?: boolean; sid?: string | null },
  holders: Map<string, unknown>,
): boolean {
  const s = sid ?? '';
  return running !== true && SID.test(s) && holders.has(s);
}

export type MigrationPlan = { kind: 'none' } | { kind: 'attach'; jobId: string } | { kind: 'stop'; pid: number };

export function migrationPlan(rec: ProcessRecord | null | undefined): MigrationPlan {
  if (!rec) return { kind: 'none' };
  if (rec.kind === 'bg' && rec.jobId !== undefined && rec.jobId !== '' && rec.jobId !== 0)
    return { kind: 'attach', jobId: String(rec.jobId) };
  return { kind: 'stop', pid: rec.pid };
}
