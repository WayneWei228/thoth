import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import type os from 'node:os';
import path from 'node:path';

import { keepAside } from './keep_aside.ts';
import { ne } from './truthy.ts';

export type Interfaces = NodeJS.Dict<os.NetworkInterfaceInfo[]>;

export function isTailscaleAddress(ip: unknown): boolean {
  if (typeof ip !== 'string') return false;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 100 && b >= 64 && b <= 127;
  }
  return /^fd7a:115c:a1e0:/i.test(ip);
}

export function tailscaleAddresses(ifaces: Interfaces | null | undefined): string[] {
  const out: string[] = [];
  for (const list of Object.values(ifaces ?? {})) {
    for (const a of list ?? []) if (!a.internal && isTailscaleAddress(a.address)) out.push(a.address);
  }
  return [...new Set(out)];
}

export function isLanAddress(ip: unknown): boolean {
  if (typeof ip !== 'string' || isTailscaleAddress(ip)) return false;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return /^f[cd][\da-f]{2}:/i.test(ip);
}

export function lanAddresses(ifaces: Interfaces | null | undefined): string[] {
  const out: string[] = [];
  for (const list of Object.values(ifaces ?? {})) {
    for (const a of list ?? []) if (!a.internal && isLanAddress(a.address)) out.push(a.address);
  }
  return [...new Set(out)].toSorted((p, q) => Number(p.includes(':')) - Number(q.includes(':')));
}

export interface ListenEntry {
  ip: string;
  plain: boolean;
}

export function listenPlan(
  ifaces: Interfaces | null | undefined,
  { testHost, testLanHost }: { testHost?: string | undefined; testLanHost?: string | undefined } = {},
): ListenEntry[] {
  if (ne(testHost) || ne(testLanHost)) {
    return [
      ...(ne(testHost) ? [{ ip: testHost, plain: true }] : []),
      ...(ne(testLanHost) ? [{ ip: testLanHost, plain: false }] : []),
    ];
  }
  return [
    ...lanAddresses(ifaces).map((ip) => ({ ip, plain: false })),
    ...tailscaleAddresses(ifaces).map((ip) => ({ ip, plain: true })),
  ];
}

export interface Cert {
  key: string;
  cert: string;
  pin: string;
}

function namedP256(certPem: string): boolean {
  try {
    const spki = new crypto.X509Certificate(certPem).publicKey.export({ type: 'spki', format: 'der' });
    return spki.length === 91 && spki.includes(Buffer.from('06082a8648ce3d030107', 'hex'));
  } catch {
    return false;
  }
}

export function certPin(certPem: string): string {
  return crypto.createHash('sha256').update(new crypto.X509Certificate(certPem).raw).digest('hex');
}

export function opensslProgram(
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = fs.existsSync,
): string {
  if (platform !== 'win32') return exists('/usr/bin/openssl') ? '/usr/bin/openssl' : 'openssl';
  const w = path.win32;
  const fromPath = (env['Path'] ?? env['PATH'] ?? '')
    .split(';')
    .filter((d) => w.isAbsolute(d) && exists(w.join(d, 'git.exe')))
    .map((d) => w.join(d, '..', 'usr', 'bin', 'openssl.exe'));
  const local = env['LOCALAPPDATA'] ?? '';
  const usual = [env['ProgramFiles'], env['ProgramW6432'], local === '' ? '' : w.join(local, 'Programs')]
    .filter((d): d is string => typeof d === 'string' && w.isAbsolute(d))
    .map((d) => w.join(d, 'Git', 'usr', 'bin', 'openssl.exe'));
  const found = [...fromPath, ...usual].find((p) => exists(p));
  if (found === undefined)
    throw new Error('no openssl: install Git for Windows (Thoth needs it), then start Thoth again');
  return found;
}

export function loadCert(home: string, rotate = false): Cert {
  const dir = path.join(home, 'remote-tls');
  const keyPath = path.join(dir, 'key.pem'),
    certPath = path.join(dir, 'cert.pem');
  if (!rotate) {
    try {
      const key = fs.readFileSync(keyPath, 'utf8'),
        cert = fs.readFileSync(certPath, 'utf8');
      crypto.createPrivateKey(key);
      if (namedP256(cert)) return { key, cert, pin: certPin(cert) };
    } catch {}
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const tmpKey = keyPath + '.new',
    tmpCert = certPath + '.new';
  fs.rmSync(tmpKey, { force: true });
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  fs.writeFileSync(tmpKey, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.chmodSync(tmpKey, 0o600);
  execFileSync(
    opensslProgram(),
    [
      'req',
      '-x509',
      '-new',
      '-key',
      tmpKey,
      '-sha256',
      '-days',
      '3650',
      '-subj',
      '/CN=Thoth remote access',
      '-out',
      tmpCert,
    ],
    { stdio: 'ignore', timeout: 20_000, windowsHide: true },
  );
  fs.renameSync(tmpKey, keyPath);
  fs.renameSync(tmpCert, certPath);
  const key = fs.readFileSync(keyPath, 'utf8'),
    cert = fs.readFileSync(certPath, 'utf8');
  return { key, cert, pin: certPin(cert) };
}

export interface RelayPairing {
  url?: string;
  phoneId: string;
  phoneSecret: string;
}

export function pairingLink({
  hosts,
  port,
  pin,
  token,
  relay,
  name,
}: {
  hosts: string[];
  port: number | string;
  pin: string;
  token: string;
  relay?: RelayPairing | null | undefined;
  name?: string | null | undefined;
}): string {
  const q = new URLSearchParams({ v: '2', hosts: hosts.join(','), port: String(port), pin, token });
  if (ne(name)) q.set('name', name.slice(0, 60));
  if (relay && ne(relay.url)) {
    q.set('relay', relay.url);
    q.set('rid', relay.phoneId);
    q.set('rkey', relay.phoneSecret);
  }
  return `ccpanel://pair?${q.toString()}`;
}

export function enabled(home: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return env['CC_PANEL_REMOTE'] === '1' || fs.existsSync(path.join(home, 'remote-enabled'));
}

export function loadToken(home: string, rotate = false): string {
  const p = path.join(home, 'remote-token');
  if (!rotate) {
    try {
      const t = fs.readFileSync(p, 'utf8').trim();
      if (t.length >= 32) return t;
    } catch {}
  }
  fs.mkdirSync(home, { recursive: true });
  if (!rotate) keepAside(p);
  const t = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(p, t + '\n', { mode: 0o600 });
  fs.chmodSync(p, 0o600);
  return t;
}

export interface TokenRequest {
  headers?: IncomingHttpHeaders | null;
  url?: string | undefined;
}

export function requestToken(req: TokenRequest): string {
  const h = req.headers?.authorization;
  if (ne(h) && /^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, '').trim();
  try {
    return new URL(req.url ?? 'undefined', 'http://x').searchParams.get('token') ?? '';
  } catch {
    return '';
  }
}

export function authorized(req: TokenRequest, token: string | null | undefined): boolean {
  const got = Buffer.from(requestToken(req));
  const want = Buffer.from(token ?? '');
  return want.length >= 32 && got.length === want.length && crypto.timingSafeEqual(got, want);
}
