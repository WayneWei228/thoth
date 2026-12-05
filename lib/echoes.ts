import crypto from 'node:crypto';

import { NOT_DELIVERED_MS, pendingEchoes, type ChatItem } from './chat.ts';
import { unwrapPastes } from './paste.ts';

export type Echo = { text: string; at: number; phase: string; id: string; sent: string; files: string[] };

export const MAX_PER_WINDOW = 20;

const norm = (t: string): string => t.replaceAll(/\s+/g, ' ').trim();

export class EchoStore {
  private byWin = new Map<string, Echo[]>();
  private retrying = new Set<string>();

  add(win: string, e: { text: string; at: number; sent: string; files: string[] }): Echo {
    const echo: Echo = { ...e, phase: 'sending', id: crypto.randomBytes(6).toString('hex') };
    this.byWin.set(win, [...this.list(win), echo].slice(-MAX_PER_WINDOW));
    return echo;
  }

  list(win: string): Echo[] {
    return this.byWin.get(win) ?? [];
  }

  remove(win: string, echo: Echo): void {
    const left = this.list(win).filter((x) => x !== echo);
    if (left.length) this.byWin.set(win, left);
    else this.byWin.delete(win);
  }

  discard(win: string, id: string): void {
    const e = this.list(win).find((x) => x.id === id);
    if (e) this.remove(win, e);
  }

  received(win: string, prompt: string, phase: string, now: number = Date.now()): void {
    const sending = this.list(win).filter((x) => x.phase === 'sending');
    const p = norm(unwrapPastes(prompt));
    const byText = p ? sending.find((x) => norm(x.text) !== '' && p.includes(norm(x.text).slice(0, 80))) : undefined;
    const e = byText ?? sending.findLast((x) => now - x.at <= NOT_DELIVERED_MS);
    if (e) e.phase = phase;
  }

  forChat(
    win: string,
    items: ChatItem[],
    now: number = Date.now(),
    mayFail = true,
  ): { text: string; at: number; phase: string; id: string }[] {
    const list = this.byWin.get(win);
    if (!list) return [];
    const left = pendingEchoes(list, items, now, undefined, mayFail);
    if (left.length) this.byWin.set(win, left);
    else this.byWin.delete(win);
    return left.map(({ text, at, phase, id }) => ({ text, at, phase, id }));
  }

  async typing<T>(win: string, echo: Echo, type: () => Promise<T | null>): Promise<T | null> {
    let out: T | null = null;
    try {
      out = await type();
    } finally {
      if (out === null) this.remove(win, echo);
    }
    return out;
  }

  async resend(win: string, id: string, send: (text: string, files: string[]) => Promise<unknown>): Promise<void> {
    const e = this.list(win).find((x) => x.id === id);
    if (!e) throw new Error('This message is no longer waiting');
    if (this.retrying.has(id)) throw new Error('This message is already being sent again');
    this.retrying.add(id);
    try {
      await send(e.sent, e.files);
      this.remove(win, e);
    } catch (error) {
      e.phase = 'failed';
      throw error;
    } finally {
      this.retrying.delete(id);
    }
  }
}
