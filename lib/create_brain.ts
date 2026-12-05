import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { redeemCode, type JoinWorld, type Me, type Reply } from './first_device.ts';
import { writeSecret } from './setup.ts';

export type { Reply } from './first_device.ts';

const BRAIN_INSTALL = 'https://thoth.build/brain-install.sh';
export const FILE = 'create-brain.json';
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const FIRST_SECRET_LEN = 52;

function randomChars(n: number): string {
  let s = '';
  for (const b of crypto.randomBytes(n)) s += ALPHA[b % ALPHA.length] ?? '';
  return s;
}
export const newFirstSecret = (): string => randomChars(FIRST_SECRET_LEN);

export function checks(data: string): string {
  const n = ALPHA.length;
  let factor = 2,
    total = 0;
  for (let i = data.length - 1; i >= 0; i--) {
    const ch = data.charAt(i);
    const add = factor * ALPHA.indexOf(ch);
    total += Math.floor(add / n) + (add % n);
    factor = 3 - factor;
  }
  const h = crypto.createHash('sha256').update(data).digest()[0] ?? 0;
  return (ALPHA[(n - (total % n)) % n] ?? '') + (ALPHA[h % n] ?? '');
}
export function newRecoveryKey(): string {
  const data = randomChars(22);
  const s = data + checks(data);
  return (s.match(/.{4}/g) ?? []).join('-');
}
export const secretHash = (s: string): string =>
  crypto.createHash('sha256').update(s.replaceAll(/[\s-]/g, '').toUpperCase()).digest('hex');

export interface Address {
  host: string;
  url: string;
  flags: string[];
}
const DOMAIN = /^([a-z\d]([a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,}$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function privateIp(o: number[]): boolean {
  const [a = 0, b = 0] = o;
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 0
  );
}
export function parseAddress(input: unknown): Address | { error: string } {
  const raw = (typeof input === 'string' ? input : '').trim().replace(/\/+$/, '');
  const loop = /^http:\/\/(127\.0\.0\.1|localhost):(\d{2,5})$/.exec(raw);
  if (loop) return { host: `${loop[1] ?? ''}:${loop[2] ?? ''}`, url: raw, flags: [] };
  const name = raw.replace(/^https:\/\//i, '').toLowerCase();
  const ip = IPV4.exec(name);
  if (ip) {
    const o = ip.slice(1).map(Number);
    if (o.some((x) => x > 255)) return { error: `${name} is not an IP address.` };
    if (privateIp(o))
      return { error: `${name} is a private address. Give the server's public IP address (or its domain).` };
    const host = `${o.join('-')}.sslip.io`;
    return { host, url: `https://${host}`, flags: ['--ip', name] };
  }
  if (DOMAIN.test(name)) return { host: name, url: `https://${name}`, flags: ['--domain', name] };
  return { error: "Give your server's public IP address (203.0.113.7) or its domain (brain.example.com)." };
}
export const installCommand = (a: Address, hash: string): string =>
  `curl -fsSL ${BRAIN_INSTALL} | sudo bash -s -- ${[...a.flags, '--first-device-hash', hash].join(' ')}`;

export interface Pending extends Address {
  secret: string;
  created: number;
}
export function readPending(home: string): Pending | null {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(home, FILE), 'utf8')) as Partial<Pending>;
    if (typeof p.secret !== 'string' || typeof p.url !== 'string' || typeof p.host !== 'string') return null;
    return {
      host: p.host,
      url: p.url,
      flags: Array.isArray(p.flags) ? p.flags.map(String) : [],
      secret: p.secret,
      created: typeof p.created === 'number' ? p.created : 0,
    };
  } catch {
    return null;
  }
}
export function cancel(home: string): void {
  fs.rmSync(path.join(home, FILE), { force: true });
}

type State = 'none' | 'waiting' | 'joined' | 'refused';
export interface View {
  state: State;
  host?: string;
  command?: string;
  created?: number;
  device?: string;
  error?: string;
  note?: string;
  pauseUntil?: number;
}
export const view = (p: Pending | null): View =>
  p
    ? { state: 'waiting', host: p.host, command: installCommand(p, secretHash(p.secret)), created: p.created }
    : { state: 'none' };

export function start(home: string, address: unknown, now = Date.now()): View | { error: string } {
  const a = parseAddress(address);
  if ('error' in a) return a;
  const p: Pending = { ...a, secret: newFirstSecret(), created: now };
  writeSecret(path.join(home, FILE), p);
  return view(p);
}

export interface World extends JoinWorld {
  health: (url: string) => Promise<Reply>;
  me: Me;
}
const healthy = (r: Reply): boolean =>
  r.status === 200 &&
  r.json !== null &&
  typeof r.json === 'object' &&
  (r.json as Record<string, unknown>)['ok'] === true;

const PAUSE_MS = 10 * 60_000;
export const autoCheck = (last: View | null, now = Date.now()): boolean =>
  last?.state !== 'refused' && (last?.pauseUntil === undefined || now >= last.pauseUntil);

export async function check(w: World, now = Date.now()): Promise<View> {
  const p = readPending(w.home);
  if (!p) return { state: 'none' };
  const waiting = view(p);
  try {
    if (!healthy(await w.health(p.url)))
      return { ...waiting, note: 'The server answers, but the brain is not ready yet.' };
  } catch {
    return waiting;
  }
  const r = await redeemCode(w, p.url, p.secret, w.me).catch((e: unknown) => ({
    status: 0,
    error: e instanceof Error ? e.message : String(e),
  }));
  if ('device' in r) {
    cancel(w.home);
    return { state: 'joined', host: p.host, device: r.device };
  }
  if (r.status === 403 || r.status === 400)
    return {
      ...waiting,
      state: 'refused',
      error: `The brain did not accept this computer's first-device code (${r.error}). It works once, for 24 hours after the install, and only while the brain has no computer. Make a new command, or join from a computer that already has.`,
    };
  if (r.status === 429)
    return {
      ...waiting,
      pauseUntil: now + PAUSE_MS,
      note: 'The brain asks this computer to wait (too many tries from this network). Thoth tries again in 10 minutes.',
    };
  return {
    ...waiting,
    note: `The brain answered, but this computer could not join yet (${r.error}). Thoth tries again.`,
  };
}

export type RecoveryState = 'show' | 'ssh' | 'set' | 'none' | 'unknown';
export interface RecoveryBrain {
  get: () => Promise<{ set: boolean; hash: string } | null>;
  post: (hash: string) => Promise<Reply>;
}
const KNOWN_MS = 60_000;
export class Recovery {
  private pending: { hub: string; key: string; id: string; ssh: boolean } | null = null;
  private readonly known = new Map<string, { state: RecoveryState; at: number }>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  start(hub: string): void {
    this.pending = { hub, key: newRecoveryKey(), id: crypto.randomBytes(6).toString('hex'), ssh: false };
  }
  private mine(hub: string): { key: string; id: string; ssh: boolean } | null {
    return this.pending?.hub === hub ? this.pending : null;
  }
  key = (hub: string): string => this.mine(hub)?.key ?? '';
  id = (hub: string): string => this.mine(hub)?.id ?? '';
  command(hub: string): string | undefined {
    const p = this.mine(hub);
    return p?.ssh === true ? `sudo brain-server recovery-key ${secretHash(p.key)}` : undefined;
  }
  forget(hub: string): void {
    this.known.delete(hub);
  }
  private remember(hub: string, state: RecoveryState): void {
    this.known.set(hub, { state, at: this.now() });
  }

  async state(hub: string, b: RecoveryBrain): Promise<RecoveryState> {
    const p = this.mine(hub);
    if (p) return p.ssh ? 'ssh' : 'show';
    const k = this.known.get(hub);
    if (k && this.now() - k.at < KNOWN_MS) return k.state;
    const r = await b.get().catch(() => null);
    const state: RecoveryState = r ? (r.set ? 'set' : 'none') : 'unknown';
    this.remember(hub, state);
    return state;
  }
  async make(hub: string, b: RecoveryBrain, opts: { replace?: boolean } = {}): Promise<void> {
    this.forget(hub);
    const replace = opts.replace === true;
    if (!replace && !this.mine(hub) && (await this.state(hub, b)) === 'set')
      throw new Error('Your brain already has a recovery key.');
    if (!this.mine(hub)) this.start(hub);
    const p = this.mine(hub);
    if (replace && p) p.ssh = true;
  }
  cancel(hub: string): void {
    if (this.mine(hub)) this.pending = null;
    this.forget(hub);
  }
  async saved(hub: string, b: RecoveryBrain): Promise<void> {
    const p = this.mine(hub);
    if (!p) throw new Error('No recovery key is waiting to be saved.');
    const hash = secretHash(p.key);
    const done = (): void => {
      if (this.pending === p) this.pending = null;
      this.remember(hub, 'set');
    };
    if (p.ssh) {
      const r = await b.get().catch(() => null);
      if (r?.hash === hash) {
        done();
        return;
      }
      throw new Error(
        r?.set === true
          ? 'The brain keeps another recovery key. Run the command shown here on the server: it replaces that one.'
          : 'The brain has no recovery key yet. Run the command shown here on the server first.',
      );
    }
    const r = await b.post(hash);
    if (r.status === 403) {
      p.ssh = true;
      return;
    }
    if (r.status === 409) {
      done();
      throw new Error(
        'Your brain already has a recovery key (made on another computer). The key shown here does not work: throw it away.',
      );
    }
    if (r.status !== 200) throw new Error(`The cloud brain did not keep the recovery key: ${replyStatus(r)}`);
    done();
  }
}
const replyStatus = (r: Reply): string => {
  const e = r.json !== null && typeof r.json === 'object' ? (r.json as Record<string, unknown>)['error'] : undefined;
  return typeof e === 'string' && e !== '' ? e : `status ${String(r.status)}`;
};
