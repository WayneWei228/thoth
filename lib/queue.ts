import crypto from 'node:crypto';

export interface Queued {
  text: string;
  routeId: string | null;
  typedAt?: number;
  qid: string;
  at: number;
  sent?: string;
  files?: string[];
  typed?: boolean;
  typing?: boolean;
}

export function drop(queue: Queued[], q: Queued): void {
  const i = queue.indexOf(q);
  if (i >= 0) queue.splice(i, 1);
}

export function newQueued(
  text: string,
  routeId: string | null,
  orig?: { sent: string; files: string[] },
  now: number = Date.now(),
): Queued {
  return { text, routeId, qid: crypto.randomBytes(6).toString('hex'), at: now, ...orig };
}

export function ownerWords(
  orig: { sent: string; files: string[] } | undefined,
  routeText: string | undefined,
): { sent: string; files: string[] } | undefined {
  return orig ?? (routeText === undefined ? undefined : { sent: routeText, files: [] });
}

export function queuedView(
  queue: Queued[] | undefined,
  typing: boolean,
): { id: string; text: string; files: string[]; at: number; typing: boolean }[] {
  return (queue ?? []).map((q, i) => ({
    id: q.qid,
    text: q.sent ?? q.text,
    files: q.files ?? [],
    at: q.at,
    typing: (typing && i === 0) || q.typing === true || q.typed === true,
  }));
}

export function unqueue(queue: Queued[], qid: string, typing: boolean): Queued {
  const i = queue.findIndex((q) => q.qid === qid);
  if (i < 0) throw new Error('This message is no longer waiting');
  if ((typing && i === 0) || queue[i]?.typing === true) throw new Error('This message is being typed now');
  if (queue[i]?.typed === true)
    throw new Error('This message was already typed into the session; it may still be sent');
  const [q] = queue.splice(i, 1);
  if (!q) throw new Error('This message is no longer waiting');
  return q;
}
