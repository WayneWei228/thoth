import { isApproved } from './devices.ts';
import { TOKEN_REFUSED } from './first_device.ts';

export const LEAVE_TIMEOUT_MS = 5000;

export function refusedByBrain(status: number, json: unknown): boolean {
  const e = typeof json === 'object' && json !== null ? (json as Record<string, unknown>)['error'] : undefined;
  return status === 401 && e === TOKEN_REFUSED;
}

export interface LeaveBrain {
  list: () => Promise<{ status: number; json: unknown }>;
  revoke: (id: string) => Promise<number>;
}

export type Told = 'told' | 'gone' | 'down' | 'refused';

export async function tellBrain(b: LeaveBrain, me: string): Promise<Told> {
  let r: { status: number; json: unknown };
  try {
    r = await b.list();
  } catch {
    return 'down';
  }
  if (r.status === 401) return 'gone';
  if (r.status !== 200 || !Array.isArray(r.json)) return 'refused';
  const row = (r.json as unknown[]).find((x): x is { id: string } => {
    const o = typeof x === 'object' && x !== null ? (x as Record<string, unknown>) : {};
    return o['name'] === me && typeof o['id'] === 'string' && isApproved(o);
  });
  if (!row) return 'gone';
  try {
    return (await b.revoke(row.id)) === 200 ? 'told' : 'refused';
  } catch {
    return 'down';
  }
}

export function leaveNote(told: Told, me: string, host: string): string {
  if (told === 'told' || told === 'gone') return '';
  if (told === 'down')
    return `The cloud brain at ${host} did not answer, so it still lists ${me}. Remove ${me} in All Devices on another computer.`;
  return `The cloud brain at ${host} did not let ${me} leave, so it still lists it. Remove ${me} in All Devices on another computer.`;
}

export function agentOnLeave(
  identity: 'own' | 'agent',
  agentHub: string,
  hub: string,
  agentFile: string,
): { removeAgent: boolean; refuse: string } {
  if (identity === 'agent') return { removeAgent: true, refuse: '' };
  if (agentHub === '') return { removeAgent: false, refuse: '' };
  if (sameHost(agentHub, hub)) return { removeAgent: true, refuse: '' };
  return {
    removeAgent: false,
    refuse: `This computer also joined the cloud brain at ${hostOf(agentHub)} with the join command (${agentFile}). Remove that file first, then choose Leave again.`,
  };
}

const hostOf = (u: string): string => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};
const sameHost = (a: string, b: string): boolean => hostOf(a) === hostOf(b);

export async function revokeByName(
  b: LeaveBrain,
  name: string,
): Promise<{ ok: true; sessions: number } | { ok: false; error: string; status: number }> {
  let r: { status: number; json: unknown };
  try {
    r = await b.list();
  } catch {
    return {
      ok: false,
      error: 'Your cloud brain does not answer, so nothing was removed. Try again when it is up',
      status: 502,
    };
  }
  if (r.status !== 200 || !Array.isArray(r.json))
    return {
      ok: false,
      error: 'Your cloud brain does not answer, so nothing was removed. Try again when it is up',
      status: 502,
    };
  const row = (r.json as unknown[]).find((x): x is { id: string; sessions?: unknown } => {
    const o = typeof x === 'object' && x !== null ? (x as Record<string, unknown>) : {};
    return o['name'] === name && typeof o['id'] === 'string' && isApproved(o);
  });
  if (!row) return { ok: false, error: `There is no computer called "${name}"`, status: 404 };
  let st: number;
  try {
    st = await b.revoke(row.id);
  } catch {
    st = 0;
  }
  if (st !== 200) return { ok: false, error: `The brain did not remove "${name}"`, status: 502 };
  return { ok: true, sessions: Number(row.sessions ?? 0) };
}
