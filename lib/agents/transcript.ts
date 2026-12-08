import { isSid } from '../sid.ts';
import type { AgentProvider, TranscriptReader } from './types.ts';

export interface TranscriptSession {
  provider: AgentProvider;
  sid: string;
  folder: string;
}

export type OlderRead = { kind: 'bad' } | { kind: 'none' } | { kind: 'read'; file: string; reader: TranscriptReader };

const fileOf = (s: TranscriptSession): string | null => (isSid(s.sid) ? s.provider.sessionFile(s.sid, s.folder) : null);

export function olderRead(s: TranscriptSession, before: string): OlderRead {
  const reader = s.provider.transcript;
  if (!(reader ? reader.itemId(before) : isSid(before))) return { kind: 'bad' };
  const file = reader ? fileOf(s) : null;
  return reader && file !== null ? { kind: 'read', file, reader } : { kind: 'none' };
}

export function toolRead(s: TranscriptSession, id: string): { file: string; reader: TranscriptReader } | null {
  const reader = s.provider.transcript;
  if (reader?.toolId(id) !== true) return null;
  const file = fileOf(s);
  return file === null ? null : { file, reader };
}
