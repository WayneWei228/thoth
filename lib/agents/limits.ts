import fs from 'node:fs';
import type * as Sqlite from 'node:sqlite';

import { resetAt } from './reset.ts';

export interface LimitHit {
  at: number;
  resetsAt: number | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const asText = (v: unknown): string =>
  typeof v === 'string' ? v : isObj(v) || Array.isArray(v) ? JSON.stringify(v) : '';

const RATE_LIMIT = 'rate_limit';

export function claudeHookLimit(event: string, payload: unknown, nowMs: number): LimitHit | null {
  if (event !== 'StopFailure' || !isObj(payload) || payload['error'] !== RATE_LIMIT) return null;
  for (const field of ['error_details', 'last_assistant_message']) {
    const at = resetAt(asText(payload[field]), nowMs);
    if (at !== null) return { at: nowMs, resetsAt: at };
  }
  return { at: nowMs, resetsAt: null };
}

function messageText(message: unknown): string {
  if (!isObj(message)) return '';
  const content = message['content'];
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as unknown[])
    .map((b) => (isObj(b) && typeof b['text'] === 'string' ? b['text'] : ''))
    .filter(Boolean)
    .join('\n');
}

export function claudeTranscriptLimit(jsonlTail: string, nowMs: number): LimitHit | null {
  const lines = jsonlTail.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i]?.trim() ?? '';
    if (!raw.startsWith('{')) continue;
    let rec: unknown;
    try {
      rec = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isObj(rec) || rec['type'] !== 'assistant') continue;
    if (rec['isApiErrorMessage'] !== true) return null;
    if (rec['error'] !== RATE_LIMIT) return null;
    const ts = typeof rec['timestamp'] === 'string' ? Date.parse(rec['timestamp']) : Number.NaN;
    const at = Number.isFinite(ts) ? Math.min(ts, nowMs) : nowMs;
    return { at, resetsAt: resetAt(messageText(rec['message']), at) };
  }
  return null;
}

export function nodeSqlite(): typeof Sqlite | null {
  const get = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  try {
    return (get?.call(process, 'node:sqlite') as typeof Sqlite | undefined) ?? null;
  } catch {
    return null;
  }
}

const PROVIDER = /^[a-z][\da-z_-]{0,23}$/;

export function helperCooldowns(dbFile: string): Record<string, number> {
  const out: Record<string, number> = {};
  if (!fs.existsSync(dbFile)) return out;
  const sqlite = nodeSqlite();
  if (!sqlite) return out;
  let db: Sqlite.DatabaseSync | undefined;
  try {
    db = new sqlite.DatabaseSync(dbFile, { readOnly: true });
    for (const row of db.prepare('SELECT provider, until FROM cooldown').all()) {
      const provider = row['provider'];
      const until = row['until'];
      if (
        typeof provider === 'string' &&
        PROVIDER.test(provider) &&
        typeof until === 'number' &&
        Number.isFinite(until)
      )
        out[provider] = until;
    }
  } catch {
    return {};
  } finally {
    try {
      db?.close();
    } catch {}
  }
  return out;
}
