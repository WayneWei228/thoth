export interface HeaderSession {
  title?: string;
  branch?: string;
  folder: string;
  device?: string;
  state: string;
  sid?: string;
}

export const MAX_NAME = 30;

export const keptName = (typed: string): string => Array.from(typed.trim()).slice(0, MAX_NAME).join('');

export function metaText(s: HeaderSession, place: string): string {
  const branch = s.branch ?? '';
  return [s.title ?? '', place, branch === '' ? '' : `⎇ ${branch}`].filter((x) => x !== '').join('  ·  ');
}

export function moreItems(
  s: HeaderSession,
  o: { pending: boolean; canFetch: boolean; fetching: boolean; reveal?: string },
): string[] {
  const r: string[] = [];
  if (!o.pending) r.push('Rename…');
  if ((s.device ?? '') === '') r.push(o.reveal ?? 'Show in Finder', 'Open in VS Code');
  if (o.canFetch) r.push(o.fetching ? 'Cancel Fetch' : 'Fetch Result');
  return r;
}

export function renamedNote(typed: string): string {
  const kept = keptName(typed);
  return kept === typed ? `Renamed to “${typed}”` : `Renamed to “${kept}”: names keep ${String(MAX_NAME)} characters`;
}
