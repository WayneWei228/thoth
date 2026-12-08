import { requestOfRow } from './remote_new.ts';

export const WINDOW_ACTIONS: ReadonlySet<string> = new Set([
  'send',
  'resend',
  'queue',
  'unqueue',
  'sendNow',
  'choose',
  'toggle',
  'submitAnswers',
  'interrupt',
  'permissionMode',
  'start',
  'rename',
  'close',
]);

export function refuseTarget(name: string, id: unknown, sessions: ReadonlySet<string>): string | null {
  if (!WINDOW_ACTIONS.has(name)) return null;
  if (typeof id !== 'string') return 'No such session';
  if (name === 'close' && requestOfRow(id) !== '') return null;
  return /^@\d+$/.test(id) && sessions.has(id) ? null : 'No such session';
}

export async function checkTarget(
  name: string,
  id: unknown,
  sessions: () => ReadonlySet<string>,
  poll: () => Promise<unknown>,
): Promise<string | null> {
  const refused = refuseTarget(name, id, sessions());
  if (refused === null || typeof id !== 'string' || !/^@\d+$/.test(id)) return refused;
  await poll();
  return refuseTarget(name, id, sessions());
}
