export const OPTION = '@thoth_responsible';
export const MARK = 'thoth-launcher';

export function byLauncher(parentArgs: string): boolean {
  return /^\/.*\/Contents\/MacOS\/ClaudePanel --launch-server(\s|$)/.test(parentArgs.trim());
}

export interface IdleFacts {
  sessions: { state: string; background?: boolean; waits?: { kind: string } }[];
  queued: number;
  routing: number;
  starting: number;
  typing: number;
  unsent: number;
}

export function idleForMove(f: IdleFacts): boolean {
  const quiet = f.sessions.every(
    (x) => (x.state === 'idle' && x.background !== true && x.waits?.kind !== 'draft') || x.state === 'stopped',
  );
  return quiet && f.queued === 0 && f.routing === 0 && f.starting === 0 && f.typing === 0 && f.unsent === 0;
}

export function isServerJob(env: NodeJS.ProcessEnv): boolean {
  if ((env['CC_PANEL_INSTANCE'] ?? '') !== '') return false;
  const suffix = env['CC_SERVICES_TEST_SUFFIX'] ?? '';
  return env['XPC_SERVICE_NAME'] === (suffix ? `com.claudepanel.server.${suffix}` : 'com.claudepanel.server');
}

export function otherSessions(names: string | null, main: string): number {
  return (names ?? '').split('\n').filter((n) => n !== '' && n !== main && !/^ccview-(?:native-)?\d+/.test(n)).length;
}

export function lastInput(panelMs: number, clients: string | null): number {
  let last = panelMs;
  for (const row of (clients ?? '').split('\n')) {
    const sec = /^\d+$/.test(row.trim()) ? Number(row.trim()) : NaN;
    if (sec * 1000 > last) last = sec * 1000;
  }
  return last;
}

export const QUIET_MS = 30_000;

export function tmuxMove({
  launched,
  mark,
  restored,
  idle,
  others,
  idlePolls,
  quietMs,
}: {
  launched: boolean;
  mark: string;
  restored: boolean;
  idle: boolean;
  others: number;
  idlePolls: number;
  quietMs: number;
}): 'restart' | 'wait' | 'shared' | 'none' {
  if (!launched || mark === MARK || !restored) return 'none';
  if (others > 0) return 'shared';
  return idle && idlePolls >= 2 && quietMs >= QUIET_MS ? 'restart' : 'wait';
}
