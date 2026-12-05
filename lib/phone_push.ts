import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { doneReady, noticeFor, noticeKey } from '../public/fixes.ts';
import type { Noticeable } from '../public/fixes.ts';

export type PushEnv = 'sandbox' | 'production';
export interface PushToken {
  token: string;
  env: PushEnv;
  at: number;
  stamp: string;
}

export const MAX_TOKENS = 8;
export const tokensPath = (home: string): string => path.join(home, 'push-tokens.json');

export const validToken = (t: unknown): t is string => typeof t === 'string' && /^[\da-f]{64,200}$/i.test(t);
export const validEnv = (e: unknown): e is PushEnv => e === 'sandbox' || e === 'production';

export function readTokens(home: string): PushToken[] {
  try {
    const raw = JSON.parse(fs.readFileSync(tokensPath(home), 'utf8')) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (x): x is PushToken =>
          typeof x === 'object' &&
          x !== null &&
          validToken((x as PushToken).token) &&
          validEnv((x as PushToken).env) &&
          typeof (x as PushToken).at === 'number' &&
          typeof (x as PushToken).stamp === 'string',
      )
      .slice(0, MAX_TOKENS);
  } catch {
    return [];
  }
}

export function saveTokens(home: string, list: readonly PushToken[]): void {
  const file = tokensPath(home);
  const tmp = `${file}.${String(process.pid)}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, JSON.stringify(list), { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

export function addToken(
  list: readonly PushToken[],
  token: string,
  env: PushEnv,
  now: number,
  stamp: string,
): PushToken[] {
  const t = token.toLowerCase();
  return [{ token: t, env, at: now, stamp }, ...list.filter((x) => x.token !== t)].slice(0, MAX_TOKENS);
}

export function pairingStamp(home: string): string {
  try {
    const t = fs.readFileSync(path.join(home, 'remote-token'), 'utf8').trim();
    return t === '' ? '' : crypto.createHash('sha256').update(t).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
}

export function removeToken(list: readonly PushToken[], token: string, notAfter = Infinity): PushToken[] {
  const t = token.toLowerCase();
  return list.filter((x) => x.token !== t || x.at > notAfter);
}

const DEAD = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic']);
export const deadToken = (reason: string): boolean => DEAD.has(reason);

export interface Alert {
  title: string;
  body: string;
  collapse: string;
  session: string;
}

export function pushMessage(id: number, t: PushToken, a: Alert): Record<string, unknown> {
  return {
    t: 'push',
    id,
    token: t.token,
    env: t.env,
    title: a.title,
    body: a.body,
    collapse: a.collapse,
    session: a.session,
  };
}

const SAFE_ID = /^[\w.:@-]{1,64}$/;

export const pushDevice = (device: string): string => device.replaceAll(/[^\w.-]/g, '-').slice(0, 40) || 'computer';

export function pushSessionKey(device: string, id: string): string | null {
  const key = `${pushDevice(device)}:${id}`;
  return SAFE_ID.test(key) ? key : null;
}

export const TITLE_MAX = 120;

export function pushTitle(name: string, suffix: string): string {
  const room = TITLE_MAX - suffix.length;
  let out = '';
  for (const ch of name) {
    if (out.length + ch.length > room) break;
    out += ch;
  }
  return out + suffix;
}

export interface PushSession extends Noticeable {
  waits?: { kind: string; text?: string };
}
export function shown(s: PushSession): PushSession {
  if (s.state !== 'idle' || !s.waits || s.waits.kind === 'draft') return s;
  return { ...s, state: 'needs', question: s.waits.text ?? '', options: [] };
}

export class PushNotices {
  private prev = new Map<string, string>();
  private atTurnStart = new Map<string, string>();
  private pendingDone = new Map<string, number>();

  next(list: readonly PushSession[], now: number, device: string): Alert[] {
    const out: Alert[] = [];
    const ids = new Set<string>();
    for (const raw of list) {
      const s = shown(raw);
      ids.add(s.id);
      const before = this.prev.get(s.id);
      if (s.state === 'working' && before !== 'working') this.atTurnStart.set(s.id, s.last ?? '');
      if (s.state !== 'idle') this.pendingDone.delete(s.id);
      let n = s.offline === true ? null : noticeFor(s, before, 'Claude');
      if (n && s.state !== 'needs') {
        this.pendingDone.set(s.id, now);
        n = null;
      }
      const since = this.pendingDone.get(s.id);
      if (
        since !== undefined &&
        s.state === 'idle' &&
        doneReady(s.last ?? '', this.atTurnStart.get(s.id), now - since)
      ) {
        this.pendingDone.delete(s.id);
        n = noticeFor(s, 'working', 'Claude');
      }
      const key = pushSessionKey(device, s.id);
      if (n && key !== null)
        out.push({
          title: pushTitle(s.name, n.title.slice(s.name.length)),
          body: '',
          collapse: key,
          session: key,
        });
      this.prev.set(s.id, noticeKey(s));
    }
    for (const m of [this.prev, this.atTurnStart, this.pendingDone])
      for (const k of m.keys()) if (!ids.has(k)) m.delete(k);
    return out;
  }
}

export const RELAY_PER_MIN = 10;
export const BUDGET = { sends: 8, windowMs: 60_000 };
export const MAX_WAIT_MS = 10 * 60_000;

export interface PushReply {
  ok: boolean;
  status: number;
  reason: string;
}
export interface PushStore {
  read: () => PushToken[];
  save: (list: PushToken[]) => void;
  stamp: () => string;
}
export interface SenderDeps {
  store: PushStore;
  send: (msg: Record<string, unknown>) => Promise<PushReply>;
  log: (line: string) => void;
}

export class PushSender {
  private sent: number[] = [];
  private waiting = new Map<string, { a: Alert; at: number }>();
  private deps: SenderDeps;
  constructor(deps: SenderDeps) {
    this.deps = deps;
  }

  register(token: unknown, env: unknown, now: number): void {
    if (!validToken(token) || !validEnv(env)) throw new Error('Not a push token');
    const { store } = this.deps;
    const stamp = store.stamp();
    if (stamp === '') throw new Error('Not paired');
    store.save(addToken(store.read(), token, env, now, stamp));
  }

  unregister(token: unknown): void {
    if (!validToken(token)) throw new Error('Not a push token');
    const { store } = this.deps;
    store.save(removeToken(store.read(), token));
  }

  get queued(): number {
    return this.waiting.size;
  }

  offer(alerts: readonly Alert[], now: number): Promise<void> {
    for (const a of alerts) {
      this.waiting.delete(a.session);
      this.waiting.set(a.session, { a, at: now });
    }
    return this.flush(now);
  }

  async flush(now: number): Promise<void> {
    if (this.waiting.size === 0) return;
    const { store } = this.deps;
    const stamp = store.stamp();
    const all = store.read();
    const tokens = all.filter((t) => t.stamp === stamp && stamp !== '');
    if (tokens.length !== all.length) this.save(tokens);
    if (tokens.length === 0) {
      this.waiting.clear();
      return;
    }
    this.sent = this.sent.filter((t) => now - t < BUDGET.windowMs);
    const jobs: Promise<boolean>[] = [];
    const going: { key: string; a: Alert; at: number }[] = [];
    for (const [key, w] of [...this.waiting]) {
      if (now - w.at > MAX_WAIT_MS) {
        this.waiting.delete(key);
        continue;
      }
      if (this.sent.length + tokens.length > BUDGET.sends) break;
      this.waiting.delete(key);
      going.push({ key, ...w });
      for (const t of tokens) {
        this.sent.push(now);
        jobs.push(this.one(t, w.a, now));
      }
    }
    const off = await Promise.all(jobs);
    off.forEach((o, i) => {
      if (!o) return;
      const n = this.sent.indexOf(now);
      if (n >= 0) this.sent.splice(n, 1);
      const g = going[Math.floor(i / tokens.length)];
      if (g && !this.waiting.has(g.key)) this.waiting.set(g.key, { a: g.a, at: g.at });
    });
  }

  private save(list: PushToken[]): void {
    try {
      this.deps.store.save(list);
    } catch (e) {
      this.deps.log(`push tokens not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async one(t: PushToken, a: Alert, startedAt: number): Promise<boolean> {
    let r: PushReply;
    try {
      r = await this.deps.send(pushMessage(0, t, a));
    } catch {
      r = { ok: false, status: 0, reason: 'send-error' };
    }
    if (r.ok) return false;
    if (r.reason === 'relay-off') return true;
    this.deps.log(`push to a phone not sent: ${r.reason || String(r.status)}`);
    if (deadToken(r.reason)) {
      const { store } = this.deps;
      this.save(removeToken(store.read(), t.token, startedAt));
    }
    return false;
  }
}
