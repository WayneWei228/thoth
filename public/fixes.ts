export const beforeFirstPoll = (m: { ts?: number; platform?: string }): boolean =>
  (m.ts ?? 0) === 0 || m.platform === undefined;

export const escapeStops = (c: {
  page: string;
  state: string;
  inTerminal: boolean;
  editable: boolean;
  repeat: boolean;
  sent: boolean;
}): boolean => c.page === 'session' && c.state === 'working' && !c.inTerminal && !c.editable && !c.repeat && !c.sent;

export const showNotice = (p: { hidden: boolean; focused: boolean }): boolean => p.hidden || !p.focused;

export interface Notice {
  title: string;
  body: string;
  id: string;
}
export interface Noticeable {
  id: string;
  name: string;
  state: string;
  question?: string;
  last?: string;
  offline?: boolean;
  options?: { n: number; label: string }[];
  waits?: { kind: string };
  ask?: { tool: string; detail: string; question?: boolean };
}

export function noticeKey(s: Noticeable): string {
  if (s.state !== 'needs') return s.state;
  if (s.waits?.kind === 'draft') return 'needs\u0001draft';
  return [
    s.state,
    s.question ?? '',
    s.ask?.tool ?? '',
    s.ask?.detail ?? '',
    ...(s.options ?? []).map((o) => `${String(o.n)} ${o.label}`),
  ].join('\u0001');
}

export function noticeFor(s: Noticeable, prev: string | undefined, agent: string): Notice | null {
  if (prev === undefined || prev === noticeKey(s) || s.offline === true) return null;
  if (s.state === 'needs') {
    const q = s.question ?? '';
    const tool = s.ask?.question === true ? '' : (s.ask?.tool ?? '');
    if (tool !== '')
      return {
        title: `${s.name} needs you`,
        body: `${agent} asks to use ${tool}. Open the session to see what it runs.`,
        id: s.id,
      };
    if ((s.options ?? []).length > 0 && s.ask?.question !== true)
      return {
        title: `${s.name} needs you`,
        body: `${agent} is waiting for your choice. Open the session to see what it asks.`,
        id: s.id,
      };
    const words = q === '' && s.ask?.question === true ? s.ask.detail : q;
    return {
      title: `${s.name} needs you`,
      body: words === '' ? `${agent} is waiting for your choice.` : words,
      id: s.id,
    };
  }
  if (prev === 'working' && s.state === 'idle') {
    const reply = (s.last ?? '').trim();
    return { title: `${s.name} is done`, body: reply === '' ? `${agent} finished its turn.` : reply, id: s.id };
  }
  return null;
}

export const DONE_WAIT_MS = 3000;
export const doneReady = (last: string, atTurnStart: string | undefined, waitedMs: number): boolean =>
  waitedMs >= DONE_WAIT_MS || atTurnStart === undefined || last !== atTurnStart;

export function noticePlace(looking: boolean, openSession: string | null, id: string): 'system' | 'none' {
  return looking && openSession === id ? 'none' : 'system';
}

export function takeBack(state: string | undefined, looking: boolean, openSession: string | null, id: string): boolean {
  return state !== 'needs' || (looking && openSession === id);
}

export const mayAskNotices = (permission: string): boolean => permission === 'default';
