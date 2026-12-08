import { SID } from './elsewhere.ts';
import { isStopped, type Proc } from './procs.ts';

export interface RestartInput {
  windowSid: string;
  panePid: string;
  pid: string;
  sid: string;
  live: boolean;
  rows: Pick<Proc, 'pid' | 'ppid' | 'stat'>[];
}

export interface RestartPlan {
  action: 'start' | 'end' | 'skip' | 'stuck';
  end: number | null;
  sid: string;
}

function jobLeader(pid: number, panePid: string, rows: RestartInput['rows']): number | null {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  let cur = byPid.get(pid);
  for (let i = 0; i < 30 && cur; i++) {
    if (!isStopped(cur)) return null;
    if (String(cur.ppid) === panePid) return cur.pid;
    cur = byPid.get(cur.ppid);
  }
  return null;
}

export function restartPlan(i: RestartInput): RestartPlan {
  const windowSid = SID.test(i.windowSid) ? i.windowSid : '';
  if (i.live) return { action: 'skip', end: null, sid: '' };
  const n = Number(i.pid);
  const row = n > 1 ? i.rows.find((r) => r.pid === n) : undefined;
  if (!row || !isStopped(row)) return { action: 'start', end: null, sid: windowSid };
  const end = jobLeader(n, i.panePid, i.rows);
  if (end === null) return { action: 'stuck', end: null, sid: '' };
  return { action: 'end', end, sid: windowSid || (SID.test(i.sid) ? i.sid : '') };
}

export interface EndDeps {
  kill: (pid: number, sig: NodeJS.Signals) => void;
  alive: (pid: number) => boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const SOFT_MS = 1500;
const HARD_MS = 1000;

async function gone(pid: number, ms: number, d: EndDeps): Promise<boolean> {
  for (const end = d.now() + ms; d.alive(pid) && d.now() < end;) await d.sleep(100);
  return !d.alive(pid);
}

export async function endProcess(pid: number, d: EndDeps): Promise<boolean> {
  const send = (sig: NodeJS.Signals): void => {
    try {
      d.kill(pid, sig);
    } catch {}
  };
  send('SIGTERM');
  send('SIGCONT');
  if (await gone(pid, SOFT_MS, d)) return true;
  send('SIGKILL');
  return gone(pid, HARD_MS, d);
}
