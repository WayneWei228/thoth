export interface PendingConfirm {
  id: string;
  label: string;
  expires: number;
  token: string;
  prompt?: string;
}

export const WAIT_TEXT = 'Confirm in Thoth with Touch ID or your password…';
export const HELLO = 'windows-hello';
export const HELLO_WAIT_TEXT = 'Confirm with Windows Hello (face, fingerprint or PIN)…';
export const waitText = (prompt: string | undefined): string => (prompt === HELLO ? HELLO_WAIT_TEXT : WAIT_TEXT);
export const WAIT_LIMIT_MS = 2 * 60_000 + 15_000;

const HEX32 = /^[\da-f]{32}$/;

export function pendingOf(status: number, json: unknown): PendingConfirm | null {
  if (status !== 202 || typeof json !== 'object' || json === null) return null;
  const p = (json as { pending?: unknown }).pending;
  if (typeof p !== 'object' || p === null) return null;
  const { id, label, expires, token, prompt } = p as Record<string, unknown>;
  return typeof id === 'string' && HEX32.test(id) && typeof label === 'string'
    ? {
        id,
        label,
        expires: typeof expires === 'number' ? expires : 0,
        token: typeof token === 'string' && HEX32.test(token) ? token : '',
        ...(prompt === HELLO ? { prompt: HELLO } : {}),
      }
    : null;
}

export interface Answer {
  status: number;
  json: unknown;
}

export const RAN_OUT: Answer = {
  status: 410,
  json: { error: 'The confirmation ran out, so nothing was done. Try again' },
};

export function settled(json: unknown): Answer | null {
  const j = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>;
  const state = j['state'];
  if (state === 'waiting' || state === 'running') return null;
  if (state === 'done') return { status: 200, json: j['result'] ?? {} };
  if (state === 'failed') {
    const status = typeof j['status'] === 'number' ? j['status'] : 400;
    return { status, json: j['result'] ?? { error: j['error'] } };
  }
  if (state === 'cancelled') return { status: 409, json: { error: 'Not confirmed, so nothing was done' } };
  return RAN_OUT;
}

export async function waitConfirmed(p: PendingConfirm, everyMs = 700, limitMs = WAIT_LIMIT_MS): Promise<Answer> {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, everyMs));
    let json: unknown;
    try {
      const r = await fetch('/api/localAuthStatus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: p.id, token: p.token }),
      });
      json = await r.json();
    } catch {
      continue;
    }
    const a = settled(json);
    if (a) return a;
  }
  return RAN_OUT;
}

interface Bridge {
  postMessage: (m: unknown) => void;
}
function appBridge(): Bridge | undefined {
  const w = globalThis as { webkit?: { messageHandlers?: Record<string, Bridge | undefined> } };
  return w.webkit?.messageHandlers?.['thothConfirm'];
}

let pageKey = '';
export function takePageKey(m: unknown): void {
  const o = (typeof m === 'object' && m !== null ? m : {}) as Record<string, unknown>;
  if (o['type'] === 'pageKey' && typeof o['key'] === 'string' && HEX32.test(o['key'])) pageKey = o['key'];
}
async function getPageKey(): Promise<string> {
  if (pageKey) return pageKey;
  await new Promise<void>((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/state?page=1`);
    } catch {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      ws.close();
      resolve();
    };
    const timer = setTimeout(done, 3000);
    ws.addEventListener('message', (e: MessageEvent<string>) => {
      try {
        takePageKey(JSON.parse(e.data));
      } catch {
        return;
      }
      if (pageKey) done();
    });
    ws.addEventListener('error', done);
  });
  return pageKey;
}

export async function helloPrompt(id: string, token = ''): Promise<Answer> {
  try {
    const key = await getPageKey();
    const r = await fetch('/api/localAuthPrompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, token, pageKey: key }),
    });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  } catch {
    return { status: 0, json: { error: 'The server does not answer' } };
  }
}

export function promptAnswer(a: Answer): Answer | null {
  const code = (a.json as { code?: unknown } | null)?.code;
  return a.status === 0 || a.status === 403 || (a.status === 409 && code === 'busy') ? null : a;
}

export async function confirmedFetch(
  url: string,
  init: RequestInit,
  onWait?: (p: PendingConfirm) => void,
): Promise<Answer> {
  const r = await fetch(url, init);
  const json: unknown = await r.json().catch(() => ({}));
  const p = pendingOf(r.status, json);
  if (!p) return { status: r.status, json };
  appBridge()?.postMessage({ id: p.id });
  onWait?.(p);
  if (p.prompt === HELLO) {
    const a = promptAnswer(await helloPrompt(p.id, p.token));
    if (a) return a;
  }
  return waitConfirmed(p);
}

export interface ConfirmCard {
  id: string;
  label: string;
}

export function confirmCards(list: unknown): ConfirmCard[] {
  if (!Array.isArray(list)) return [];
  const out: ConfirmCard[] = [];
  for (const x of list as unknown[]) {
    if (typeof x !== 'object' || x === null) continue;
    const { id, label } = x as Record<string, unknown>;
    if (typeof id === 'string' && HEX32.test(id) && typeof label === 'string') out.push({ id, label });
  }
  return out;
}

export const CARD_HEADER = 'Needs your confirmation';

export function confirmCardHtml(c: ConfirmCard, open: boolean, esc: (s: string) => string): string {
  return (
    `<span class="sub">${esc(c.label)}</span>` +
    (open ? '<span class="jc">Windows Hello is open…</span>' : '') +
    `<span class="jb"><button class="btn small primary" data-testid="confirm.ok"${open ? ' disabled' : ''} title="Confirm with Windows Hello">Confirm</button>` +
    `<button class="btn small" data-testid="confirm.cancel"${open ? ' disabled' : ''}>Cancel</button></span>`
  );
}
