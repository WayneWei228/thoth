import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';

export const SERVICE = 'com.claudepanel.speech';
export const TOOL = '/usr/bin/security';
export const NOT_FOUND = 44;
export const MAX_TOKEN = 512;
export const MAX_URL = 2048;
export const RETRY_MS = 30_000;
export const NEEDS_MAC = 'A speech server can be set only on a Mac';
export const KEYCHAIN_FAILED = 'The Keychain of this Mac did not keep the speech server. Unlock the Mac and try again.';

export interface SpeechServer {
  url: string;
  token: string;
}

export interface ToolResult {
  code: number;
  out: string;
}
export type RunTool = (args: string[], input: string) => Promise<ToolResult>;

const loopback = new net.BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  const family = net.isIP(host);
  if (family === 4) return loopback.check(host, 'ipv4');
  if (family === 6) return loopback.check(host, 'ipv6');
  return host === 'localhost';
}

export function normalize(url: unknown, token: unknown): SpeechServer {
  const address = typeof url === 'string' ? url.trim() : '';
  const key = typeof token === 'string' ? token.trim() : '';
  if (address === '') throw new Error('Enter the address of the speech server');
  if (address.length > MAX_URL) throw new Error('The address is too long');
  let u: URL;
  try {
    u = new URL(address);
  } catch {
    throw new Error('This is not an address. It looks like https://speech.example.com');
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u.hostname)))
    throw new Error('The address must start with https:// so the token and your voice are encrypted');
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '')
    throw new Error('The address must have no user name, query or fragment');
  if (key.length > MAX_TOKEN || /[\s\p{Cc}]/u.test(key)) throw new Error('The token must be one word with no spaces');
  return { url: `${u.origin}${u.pathname.replace(/\/+$/, '')}`, token: key };
}

export function account(home: string): string {
  return crypto.createHash('sha256').update(home).digest('hex').slice(0, 32);
}

export function encode(s: SpeechServer): string {
  return Buffer.from(JSON.stringify({ url: s.url, token: s.token })).toString('base64url');
}

export function decode(text: string): SpeechServer | null {
  try {
    const o: unknown = JSON.parse(Buffer.from(text.trim(), 'base64url').toString('utf8'));
    if (typeof o !== 'object' || o === null) return null;
    const { url, token } = o as Record<string, unknown>;
    return normalize(url, token);
  } catch {
    return null;
  }
}

export const runSecurity: RunTool = (args, input) =>
  new Promise((resolve) => {
    const p = spawn(TOOL, args, { stdio: ['pipe', 'pipe', 'ignore'], timeout: 5000 });
    let out = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      out += d;
    });
    p.on('error', () => {
      resolve({ code: -1, out: '' });
    });
    p.on('close', (code) => {
      resolve({ code: code ?? -1, out });
    });
    p.stdin.on('error', () => undefined);
    p.stdin.end(input);
  });

export class Store {
  private kept: SpeechServer | null = null;
  private reading: Promise<SpeechServer | null> | null = null;
  private known = false;
  private changes = 0;
  private unansweredAt: number | null = null;
  private readonly home: string;
  private readonly run: RunTool;
  private readonly now: () => number;
  readonly available: boolean;

  constructor(
    home: string,
    run: RunTool = runSecurity,
    platform: NodeJS.Platform = process.platform,
    now: () => number = Date.now,
  ) {
    this.home = home;
    this.run = run;
    this.now = now;
    this.available = platform === 'darwin';
  }

  private keep(value: SpeechServer | null): void {
    this.changes += 1;
    this.kept = value;
    this.known = true;
    this.unansweredAt = null;
  }

  private async read(): Promise<{ found: SpeechServer | null; answered: boolean }> {
    const r = await this.run(['find-generic-password', '-s', SERVICE, '-a', account(this.home), '-w'], '');
    if (r.code === 0) return { found: decode(r.out), answered: true };
    return { found: null, answered: r.code === NOT_FOUND };
  }

  get(): Promise<SpeechServer | null> {
    if (!this.available || this.known) return Promise.resolve(this.kept);
    if (this.unansweredAt !== null && this.now() - this.unansweredAt < RETRY_MS) return Promise.resolve(null);
    if (this.reading) return this.reading;
    const before = this.changes;
    const reading = this.read().then((r) => {
      if (this.reading === reading) this.reading = null;
      if (this.changes !== before) return this.kept;
      if (r.answered) this.keep(r.found);
      else this.unansweredAt = this.now();
      return r.found;
    });
    this.reading = reading;
    return reading;
  }

  async set(url: unknown, token: unknown): Promise<SpeechServer> {
    if (!this.available) throw new Error(NEEDS_MAC);
    const next = normalize(url, token);
    await this.run(
      ['-i'],
      `add-generic-password -U -s ${SERVICE} -a ${account(this.home)} -l "Thoth speech server" -w ${encode(next)}\n`,
    );
    const back = (await this.read()).found;
    if (back?.url !== next.url || back.token !== next.token) throw new Error(KEYCHAIN_FAILED);
    this.keep(next);
    return next;
  }

  async clear(): Promise<void> {
    if (!this.available) return;
    await this.run(['delete-generic-password', '-s', SERVICE, '-a', account(this.home)], '');
    const r = await this.read();
    if (r.found !== null || !r.answered) throw new Error(KEYCHAIN_FAILED);
    this.keep(null);
  }
}

export function reply(s: SpeechServer | null): SpeechServer {
  return { url: s?.url ?? '', token: s?.token ?? '' };
}

export interface Reader {
  viaRemote: boolean;
  phone: boolean;
  thisMac: boolean;
  host: string | undefined;
  origin: string | undefined;
  origins: ReadonlySet<string>;
}

function loopbackHost(host: string | undefined): boolean {
  if (host === undefined || host === '') return false;
  try {
    return isLoopback(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

export function mayRead(from: Reader): boolean {
  if (from.viaRemote) return from.phone;
  if (!from.thisMac || !loopbackHost(from.host)) return false;
  return from.origin === undefined || from.origin === '' || from.origins.has(from.origin);
}
