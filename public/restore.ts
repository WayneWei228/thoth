import type { Page } from './pages.js';

export interface LastPage {
  page: Page['name'];
  id?: string;
  sid?: string;
}
export const LAST_PAGE_KEY = 'lastPage';

export function lastPageFor(p: Page, known: string, saved: LastPage | null): LastPage {
  if (p.name === 'setup') return { page: 'settings' };
  if (p.name !== 'session') return { page: p.name };
  const sid = known !== '' ? known : saved?.page === 'session' && saved.id === p.id ? (saved.sid ?? '') : '';
  return { page: 'session', id: p.id, sid };
}

export function parseLastPage(text: string | null): LastPage | null {
  if (text === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const str = (x: unknown): string => (typeof x === 'string' ? x : '');
  const page = str(o['page']);
  if (page === 'home' || page === 'sessions' || page === 'devices' || page === 'settings') return { page };
  if (page === 'setup') return { page: 'settings' };
  if (page === 'session') return { page, id: str(o['id']), sid: str(o['sid']) };
  return null;
}

export function startPage(saved: LastPage | null): Page {
  if (!saved) return { name: 'home' };
  if (saved.page === 'session')
    return saved.id?.startsWith('@') === true ? { name: 'session', id: saved.id } : { name: 'home' };
  return { name: saved.page };
}

export function savedSid(saved: LastPage | null, id: string): string | null {
  const sid = saved?.page === 'session' && saved.id === id ? (saved.sid ?? '') : '';
  return sid === '' ? null : sid;
}

export interface RestoreWait {
  pending: boolean;
  until: number | null;
}
export const WAIT_MS = 8000;

export type RestoreStep =
  { kind: 'open'; id: string } | { kind: 'sessions' } | { kind: 'wait' } | { kind: 'stay'; confirm: boolean };

export interface RestoreInput {
  id: string;
  sessions: readonly { id: string; sid?: string | undefined }[];
  connected: boolean;
  restoring: boolean;
  saved: LastPage | null;
  now: number;
}

export function restoreStep(inp: RestoreInput, w: RestoreWait): { step: RestoreStep; wait: RestoreWait } {
  let { pending, until } = w;
  if (pending && inp.connected) {
    pending = false;
    until = inp.now + WAIT_MS;
  }
  const waiting = pending || inp.restoring || (until !== null && inp.now < until);
  const here = inp.sessions.find((s) => s.id === inp.id);
  const hereSid = here?.sid ?? '';
  const want = savedSid(inp.saved, inp.id);
  const launching = pending || until !== null;
  const done = (step: RestoreStep): { step: RestoreStep; wait: RestoreWait } => ({ step, wait: { pending, until } });
  if (inp.connected && want !== null && (!here || ((launching || inp.restoring) && hereSid !== want))) {
    const s = inp.sessions.find((x) => x.sid === want);
    if (s) {
      until = null;
      return done({ kind: 'open', id: s.id });
    }
    if (waiting) return done({ kind: 'wait' });
    until = null;
    if (!here || hereSid !== '') return done({ kind: 'sessions' });
  }
  if (!here && inp.connected) {
    if (waiting) return done({ kind: 'wait' });
    until = null;
    return done({ kind: 'sessions' });
  }
  const confirm = !!here && (!launching || want === null || hereSid === want || !waiting);
  if (confirm) until = null;
  return done({ kind: 'stay', confirm });
}

export const draftKeyFor = (id: string, sid: string | undefined): string =>
  sid !== undefined && sid !== '' ? `sid.${sid}` : id;

export const textKey = (k: string): string => `draft.${k}`;
export const filesKey = (k: string): string => `draftFiles.${k}`;

export function parseFiles(text: string | null): string[] {
  if (text === null) return [];
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [];
  } catch {
    return [];
  }
}

export interface DraftStore {
  get: (k: string) => string | null;
  set: (k: string, v: string | null) => void;
}

export function moveDraft(
  st: DraftStore,
  m: { old: string; key: string; boxEmpty: boolean; typed: boolean; saved: LastPage | null; afterRestart: boolean },
): 'none' | 'load' | 'carry' {
  const { old, key } = m;
  if (old === key) return 'none';
  if (m.boxEmpty) return 'load';
  if (old.startsWith('sid.') && key.startsWith('sid.')) return 'load';
  const drop = (): void => {
    st.set(textKey(old), null);
    st.set(filesKey(old), null);
  };
  const win = old.startsWith('@');
  if (st.get(textKey(key)) !== null || st.get(filesKey(key)) !== null) {
    if (win) drop();
    return 'load';
  }
  const owned = m.saved?.page === 'session' && m.saved.id === old && (m.saved.sid ?? '') === '';
  if (win && m.afterRestart && !m.typed && !owned) {
    drop();
    return 'load';
  }
  drop();
  return 'carry';
}

export function openKey(id: string, sid: string | undefined, saved: LastPage | null): string {
  if (sid !== undefined && sid !== '') return draftKeyFor(id, sid);
  return draftKeyFor(id, savedSid(saved, id) ?? undefined);
}

export function shouldSave(next: LastPage, saved: LastPage | null, launching: boolean): boolean {
  if (JSON.stringify(next) === JSON.stringify(saved)) return false;
  return launching || (saved?.page === 'session' && saved.id === next.id);
}
