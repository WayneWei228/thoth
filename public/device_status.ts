export interface Presence {
  online?: boolean | null;
  lastHeartbeat?: number;
  lastSeen?: number;
}
export type PresenceState = 'online' | 'offline' | 'unknown';

export function presence(d: Presence): PresenceState {
  if (d.online === true) return 'online';
  return d.online === false ? 'offline' : 'unknown';
}

export function presenceText(d: Presence, ago: (t: number) => string): string {
  const p = presence(d);
  if (p === 'online') return 'Online';
  const last = (d.lastHeartbeat ?? 0) || (d.lastSeen ?? 0);
  if (p === 'offline') return last > 0 ? `Offline · last seen ${ago(last)}` : 'Offline';
  return (d.lastSeen ?? 0) > 0 ? `Last sent ${ago(d.lastSeen ?? 0)}` : '';
}

export interface BrainDevice {
  name: string;
  transport?: string;
  ok?: number | boolean;
  silent?: boolean;
  error?: string;
  sessions?: number;
  last_sync?: number | string;
  online?: boolean | null;
  last_heartbeat?: number | null;
  removed?: boolean;
  canKeep?: boolean;
}

export function chipText(
  d: BrainDevice,
  ago: (ms: number) => string,
): { text: string; warn: boolean; dot: 'idle' | 'stopped' | 'needs' } {
  if (d.removed === true)
    return { text: `${String(d.sessions ?? 0)} sessions kept · removed`, warn: false, dot: 'stopped' };
  const ok = d.ok === 1 || d.ok === true;
  const silent = ok && d.silent === true;
  const offline = d.online === false && d.transport !== 'local' && (ok || (d.error ?? '') === '');
  const n = String(d.sessions ?? 0);
  const sync = d.last_sync === undefined || d.last_sync === '' ? null : Number(d.last_sync);
  const synced = sync === null ? 'never' : ago(sync * 1000);
  const seenAt = d.last_heartbeat ?? sync;
  const seen = seenAt === null ? 'Offline' : `Offline · last seen ${ago(seenAt * 1000)}`;
  const text = offline
    ? `${n} sessions · ${seen}`
    : silent
      ? `${n} sessions · nothing new for ${synced}`
      : ok
        ? `${n} sessions · synced ${synced}`
        : `offline: ${d.error ?? ''}`;
  const dot = offline || silent ? 'stopped' : ok ? 'idle' : 'needs';
  return { text, warn: silent || offline, dot };
}

export function onRev(last: number | undefined, rev: number | undefined, shown: boolean): 'none' | 'reload' | 'later' {
  if (rev === undefined || rev === last || last === undefined) return 'none';
  return shown ? 'reload' : 'later';
}

const sessions = (n: number): string => `${String(n)} session${n === 1 ? '' : 's'}`;

export function removeQuestion(d: { name: string; sessions?: number; removed?: boolean; canKeep?: boolean }): {
  title: string;
  text: string;
  option: string | null;
  button: string;
} {
  const n = d.sessions ?? 0;
  if (d.removed === true)
    return {
      title: `Delete what the brain keeps from “${d.name}”?`,
      text: `${d.name} was removed earlier. The brain still has its ${sessions(n)} and memory files; they are deleted.`,
      option: null,
      button: 'Delete',
    };
  const what = `${d.name} stops sending at once and shows that it was removed; your other computers drop it right away. It can join again with a code from Add Computer.`;
  return {
    title: `Remove “${d.name}”?`,
    text: d.canKeep === false ? `${what} Its ${sessions(n)} and memory files are deleted from the brain.` : what,
    option: d.canKeep === false ? null : `Also delete its ${sessions(n)} and memory files from the brain`,
    button: 'Remove',
  };
}

export const removeDone = (name: string, n: number, kept: boolean): string =>
  kept
    ? `Removed ${name}: its ${sessions(n)} stay in the brain`
    : `Removed ${name}: ${sessions(n)} deleted from the brain`;
