import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';

import { findBin } from './bin.ts';
import type { AgentProvider, DetectIo, Detection } from './types.ts';

export const accountHash = (id: string): string =>
  id ? crypto.createHash('sha256').update(id).digest('hex').slice(0, 16) : '';

export function jwtClaims(token: unknown): Record<string, unknown> {
  if (typeof token !== 'string') return {};
  const part = token.split('.')[1];
  if (part === undefined) return {};
  try {
    const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const firstLine = (out: string | null): string => (out ?? '').trim().split('\n')[0]?.trim() ?? '';

export async function located(
  io: DetectIo,
  bin: string,
  name: string,
  install: string,
): Promise<{ file: string; version: string } | Detection> {
  const file = io.which(bin);
  if (file === null) return missing(name, install);
  return { file, version: firstLine(await io.run(file, ['--version'], 8000)) };
}

export const missing = (name: string, install: string): Detection => ({
  installed: false,
  version: '',
  loggedIn: null,
  plan: '',
  account: '',
  reason: `${name} is not installed. ${install}`,
});

export const realIo: DetectIo = {
  which: (bin) => findBin(bin),
  run: (bin, args, timeoutMs) =>
    new Promise((resolve) => {
      try {
        execFile(bin, args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (e, out) => {
          resolve(e && (typeof e.code !== 'number' || e.killed === true) ? null : out);
        });
      } catch {
        resolve(null);
      }
    }),
  read: (file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  },
  exists: (file) => fs.existsSync(file),
  env: process.env,
  home: os.homedir(),
};

export const DETECT_TTL_MS = 5 * 60_000;

interface Entry {
  at: number;
  v: Detection | null;
  running: Promise<Detection> | null;
}

export class DetectCache {
  private readonly entries = new Map<string, Entry>();
  private readonly io: DetectIo;
  private readonly ttl: number;
  private readonly now: () => number;

  constructor(io: DetectIo = realIo, ttl: number = DETECT_TTL_MS, now: () => number = Date.now) {
    this.io = io;
    this.ttl = ttl;
    this.now = now;
  }

  peek(p: AgentProvider): Detection | null {
    return this.entries.get(p.id)?.v ?? null;
  }

  async get(p: AgentProvider): Promise<Detection> {
    const e = this.entries.get(p.id) ?? { at: 0, v: null, running: null };
    this.entries.set(p.id, e);
    if (e.running) return e.running;
    if (e.v && this.now() - e.at < this.ttl) return e.v;
    e.running = p
      .detect(this.io)
      .catch((): Detection => ({ ...missing(p.name, ''), reason: `${p.name} could not be checked.` }))
      .then((v) => {
        e.v = v;
        e.at = this.now();
        e.running = null;
        return v;
      });
    return e.running;
  }
}
