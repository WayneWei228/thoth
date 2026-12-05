import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { QuotaStatus } from './report.ts';

export interface QuotaWindow {
  name: string;
  remaining_percent: number;
  resets_at: number | null;
  scope?: string;
}
export interface QuotaProbe {
  status: QuotaStatus;
  remaining_percent: number | null;
  resets_at: number | null;
  windows: QuotaWindow[];
  plan?: string;
  account?: string;
}
export interface RawWindow {
  name: string;
  remaining_percent: unknown;
  resets_at: unknown;
  scope?: string;
}

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_BYTES = 1024 * 1024;
const PLAN = /^[\w .+-]{1,40}$/;
const cleanPlan = (v: unknown): string | undefined => (typeof v === 'string' && PLAN.test(v) ? v : undefined);

const UNKNOWN: QuotaProbe = { status: 'unknown', remaining_percent: null, resets_at: null, windows: [] };
const unknown = (): QuotaProbe => ({ ...UNKNOWN, windows: [] });

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const record = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function epochSeconds(v: unknown): number | null {
  if (finite(v)) return v > 0 ? v : null;
  if (typeof v === 'string' && v !== '') {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms / 1000 : null;
  }
  return null;
}

function remainingFromUsed(used: unknown): number | null {
  if (!finite(used) || used < 0) return null;
  return 100 - Math.min(used, 100);
}

export const accountHash = (id: string): string => crypto.createHash('sha256').update(id).digest('hex').slice(0, 16);

export function snapshot(windows: readonly RawWindow[], nowMs: number): QuotaProbe {
  const now = nowMs / 1000;
  const valid: QuotaWindow[] = [];
  for (const w of windows) {
    const left = w.remaining_percent;
    if (!finite(left) || left < 0 || left > 100) continue;
    const reset = epochSeconds(w.resets_at);
    if (reset !== null && reset <= now) continue;
    valid.push(
      w.scope === undefined
        ? { name: w.name, remaining_percent: left, resets_at: reset }
        : { name: w.name, remaining_percent: left, resets_at: reset, scope: w.scope },
    );
  }
  const wide = valid.filter((w) => w.scope === undefined);
  if (wide.length === 0) return { ...unknown(), windows: valid };
  const remaining = Math.min(...wide.map((w) => w.remaining_percent));
  const exhausted = wide.filter((w) => w.remaining_percent <= 0);
  if (exhausted.length === 0)
    return { status: 'available', remaining_percent: remaining, resets_at: null, windows: valid };
  const resets = exhausted.map((w) => w.resets_at);
  const resetsAt = resets.every((r): r is number => r !== null) ? Math.max(...resets) : null;
  return { status: 'exhausted', remaining_percent: remaining, resets_at: resetsAt, windows: valid };
}

export type SpawnFn = (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess;

export interface CodexProbeOptions {
  bin: string;
  timeoutMs?: number;
  now?: number;
  spawn?: SpawnFn;
}

async function killChild(child: ChildProcess, group: boolean): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => {
      resolve();
    });
    setTimeout(resolve, 1000).unref();
  });
  try {
    if (group) process.kill(-pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
  await exited;
}

function rpc(child: ChildProcess, deadline: Promise<never>) {
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let failed: Error | null = null;
  const failAll = (e: Error): void => {
    failed ??= e;
    for (const w of waiting.values()) w.reject(e);
    waiting.clear();
  };
  let pending = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    pending += chunk;
    let nl = pending.indexOf('\n');
    while (nl >= 0) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      nl = pending.indexOf('\n');
      let msg: Record<string, unknown> | null;
      try {
        msg = record(JSON.parse(line));
      } catch {
        continue;
      }
      const id = msg?.['id'];
      if (msg === null || typeof id !== 'number') continue;
      const w = waiting.get(id);
      if (w === undefined) continue;
      waiting.delete(id);
      if ('error' in msg) w.reject(new Error('rpc error'));
      else w.resolve(msg['result']);
    }
    if (pending.length > MAX_BYTES) failAll(new Error('line too long'));
  });
  child.stdout?.on('end', () => {
    failAll(new Error('closed'));
  });
  child.stdin?.on('error', failAll);
  child.on('error', failAll);
  child.on('exit', () => {
    failAll(new Error('exited'));
  });
  let next = 1;
  const write = (o: unknown): void => {
    child.stdin?.write(`${JSON.stringify(o)}\n`);
  };
  return {
    notify: (method: string): void => {
      write({ method });
    },
    call: (method: string, params?: unknown): Promise<unknown> => {
      if (failed) return Promise.reject(failed);
      const id = next++;
      const answer = new Promise<unknown>((resolve, reject) => waiting.set(id, { resolve, reject }));
      write(params === undefined ? { id, method } : { id, method, params });
      return Promise.race([answer, deadline]);
    },
  };
}

function codexProbe(accountRes: unknown, limitsRes: unknown, nowMs: number): QuotaProbe {
  const acc = record(record(accountRes)?.['account']);
  if (acc?.['type'] !== 'chatgpt') return unknown();
  const limits = record(record(limitsRes)?.['rateLimits']);
  const windows: RawWindow[] = [];
  for (const name of ['primary', 'secondary']) {
    const w = record(limits?.[name]);
    if (w) windows.push({ name, remaining_percent: remainingFromUsed(w['usedPercent']), resets_at: w['resetsAt'] });
  }
  const out = snapshot(windows, nowMs);
  const plan = cleanPlan(acc['planType'] ?? acc['plan_type']);
  if (plan !== undefined) out.plan = plan;
  const who = [acc['id'], acc['email']].find((v): v is string => typeof v === 'string' && v !== '');
  if (who !== undefined) out.account = accountHash(who);
  return out;
}

export async function probeCodex(opts: CodexProbeOptions): Promise<QuotaProbe> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const group = process.platform !== 'win32';
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    child = (opts.spawn ?? nodeSpawn)(opts.bin, ['app-server', '--listen', 'stdio://', '-c', 'mcp_servers={}'], {
      cwd: os.homedir(),
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: group,
    });
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('timeout'));
      }, timeoutMs);
    });
    deadline.catch(() => undefined);
    const conn = rpc(child, deadline);
    await conn.call('initialize', { clientInfo: { name: 'thoth-quota', version: '1.0' } });
    conn.notify('initialized');
    const account = await conn.call('account/read', { refreshToken: false });
    const limits = await conn.call('account/rateLimits/read');
    return codexProbe(account, limits, opts.now ?? Date.now());
  } catch {
    return unknown();
  } finally {
    clearTimeout(timer);
    if (child) await killChild(child, group);
  }
}

const SCOPED = 'seven_day_';
const SCOPE = /^[a-z\d_]{1,32}$/;
const MAX_WINDOWS = 16;
export const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

export interface ClaudeProbeOptions {
  home: string;
  env: Record<string, string | undefined>;
  now: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function readToken(file: string, nowMs: number): { token: string; plan?: string } | null {
  let raw: string;
  try {
    if (fs.statSync(file).size > MAX_BYTES) return null;
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let oauth: Record<string, unknown> | null;
  try {
    oauth = record(record(JSON.parse(raw))?.['claudeAiOauth']);
  } catch {
    return null;
  }
  const token = oauth?.['accessToken'];
  if (typeof token !== 'string' || token === '' || /[\s]/.test(token)) return null;
  const expires = oauth?.['expiresAt'];
  if (!finite(expires) || expires <= nowMs) return null;
  const plan = cleanPlan(oauth?.['subscriptionType']);
  return plan !== undefined ? { token, plan } : { token };
}

async function readCapped(res: Response): Promise<string | null> {
  if (res.body === null) return '';
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

export async function probeClaude(opts: ClaudeProbeOptions): Promise<QuotaProbe> {
  const cfg = opts.env['CLAUDE_CONFIG_DIR'];
  const dir = cfg !== undefined && cfg !== '' ? cfg : path.join(opts.home, '.claude');
  const cred = readToken(path.join(dir, '.credentials.json'), opts.now);
  if (cred === null) return unknown();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new Error('timeout'));
    }, timeoutMs);
  });
  deadline.catch(() => undefined);
  try {
    const body = await Promise.race([
      (async (): Promise<string | null> => {
        const res = await fetchImpl(CLAUDE_USAGE_URL, {
          headers: { Authorization: `Bearer ${cred.token}`, 'anthropic-beta': 'oauth-2025-04-20' },
          signal: ctrl.signal,
          redirect: 'error',
        });
        if (res.status !== 200) return null;
        return readCapped(res);
      })(),
      deadline,
    ]);
    const usage = body === null ? null : record(JSON.parse(body));
    if (usage === null) return unknown();
    const windows: RawWindow[] = [];
    for (const [name, v] of Object.entries(usage)) {
      const w = record(v);
      if (w === null) continue;
      const raw = { name, remaining_percent: remainingFromUsed(w['utilization']), resets_at: w['resets_at'] };
      if (name === 'five_hour' || name === 'seven_day') windows.push(raw);
      else if (name.startsWith(SCOPED) && SCOPE.test(name.slice(SCOPED.length)) && windows.length < MAX_WINDOWS)
        windows.push({ ...raw, scope: name.slice(SCOPED.length) });
    }
    const out = snapshot(windows, opts.now);
    if (cred.plan !== undefined && out.status !== 'unknown') out.plan = cred.plan;
    return out;
  } catch {
    return unknown();
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
}
