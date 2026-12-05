export function pendingNote(phase: string | undefined): { note: string; retry: boolean } {
  if (phase === 'failed') return { note: 'Not delivered', retry: true };
  return { note: 'Sending…', retry: false };
}

export function queuedNote(typing: boolean): string {
  return typing ? 'Being typed now' : 'Queued: sent when the session is ready';
}

const LIVE: Record<string, string> = {
  sending: 'Sending…',
  brain: 'Looking up related past work…',
  working: 'Claude is working…',
};

export function pendingLive(phase: string | undefined): string {
  if (phase === 'failed') return '';
  return LIVE[phase ?? ''] ?? LIVE['sending'] ?? '';
}
