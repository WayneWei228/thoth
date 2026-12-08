import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import type { Duplex } from 'node:stream';
import path from 'node:path';
import tls from 'node:tls';

import WebSocket from 'ws';

import { keepAside } from './keep_aside.ts';
import * as Mux from './peer_mux.ts';
import * as Relay from './relay_client.ts';
import { type Build, cleanBuild, STATES } from './self_update.ts';

const INFO = 'thoth-peer-link-v1';

export interface KeyPair {
  pub: string;
  priv: string;
}

export function newKeyPair(): KeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const jwk = privateKey.export({ format: 'jwk' });
  return { pub: publicKey.export({ format: 'jwk' }).x ?? '', priv: jwk.d ?? '' };
}

export const keyId = (pub: string): string =>
  crypto.createHash('sha256').update(Buffer.from(pub, 'base64url')).digest('hex').slice(0, 16);

const KEY = /^[\w-]{43}$/;
const pubKey = (x: string): crypto.KeyObject =>
  crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x }, format: 'jwk' });

function derive(shared: Buffer, eph: Buffer, to: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.concat([eph, to]), INFO, 32));
}

export function seal(pub: string, text: string): string {
  if (!KEY.test(pub)) throw new Error('bad public key');
  const eph = crypto.generateKeyPairSync('x25519');
  const ephPub = Buffer.from(eph.publicKey.export({ format: 'jwk' }).x ?? '', 'base64url');
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: pubKey(pub) });
  const key = derive(shared, ephPub, Buffer.from(pub, 'base64url'));
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([ephPub, nonce, c.getAuthTag(), ct]).toString('base64url');
}

export function open(kp: KeyPair, blob: string): string | null {
  try {
    const b = Buffer.from(blob, 'base64url');
    if (b.length < 61) return null;
    const ephPub = b.subarray(0, 32),
      nonce = b.subarray(32, 44),
      tag = b.subarray(44, 60),
      ct = b.subarray(60);
    const priv = crypto.createPrivateKey({
      key: { kty: 'OKP', crv: 'X25519', x: kp.pub, d: kp.priv },
      format: 'jwk',
    });
    const shared = crypto.diffieHellman({ privateKey: priv, publicKey: pubKey(ephPub.toString('base64url')) });
    const d = crypto.createDecipheriv('aes-256-gcm', derive(shared, ephPub, Buffer.from(kp.pub, 'base64url')), nonce);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function loadKeyPair(home: string, fresh = false): KeyPair {
  const p = path.join(home, 'peer-key.json');
  try {
    const k = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<KeyPair>;
    if (!fresh && KEY.test(k.pub ?? '') && KEY.test(k.priv ?? '')) return k as KeyPair;
  } catch {}
  const kp = newKeyPair();
  fs.mkdirSync(home, { recursive: true });
  if (!fresh) keepAside(p);
  const tmp = `${p}.${String(process.pid)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(kp) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, p);
  return kp;
}

export const MAX_KEYS = 16;

export function sealFor(
  keys: readonly { id?: unknown; key?: unknown }[],
  link: string,
  own = '',
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys.slice(0, MAX_KEYS)) {
    const pub = typeof k.key === 'string' ? k.key : '';
    if (KEY.test(pub) && k.id === keyId(pub) && k.id !== own) out[keyId(pub)] = seal(pub, link);
  }
  return out;
}

export function oneAtATime(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  const go = async (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        await run();
      } finally {
        running = null;
      }
    })();
    let failed: Error | null = null;
    try {
      await running;
    } catch (error) {
      failed = error instanceof Error ? error : new Error(String(error));
    }
    if (again) {
      again = false;
      await go();
    }
    if (failed !== null) throw failed;
  };
  return go;
}

export interface PeerPlan {
  read: boolean;
  publish: boolean;
}
export function peerPlan(o: { mesh: boolean; device: boolean }): PeerPlan {
  return { read: o.mesh && o.device, publish: o.device };
}

export interface PeerLink {
  pin: string;
  token: string;
  name: string;
  relay: { url: string; id: string; secret: string };
  peer: string;
}

export function parseLink(link: unknown): PeerLink | null {
  if (typeof link !== 'string' || !link.startsWith('ccpanel://pair?') || link.length > 3000) return null;
  const q = new URLSearchParams(link.slice('ccpanel://pair?'.length));
  const pin = q.get('pin') ?? '',
    token = q.get('token') ?? '',
    url = q.get('relay') ?? '',
    id = q.get('rid') ?? '',
    secret = q.get('rkey') ?? '';
  if (q.get('v') !== '2' || !/^[\da-f]{64}$/.test(pin) || !/^[\w-]{32,128}$/.test(token)) return null;
  if (!Relay.validUrl(url) || !/^[\w-]{8,64}$/.test(id) || !/^[\w-]{32,128}$/.test(secret)) return null;
  const peer = q.get('peer') ?? '';
  return {
    pin,
    token,
    name: (q.get('name') ?? '').slice(0, 60),
    relay: { url: url.replace(/\/+$/, ''), id, secret },
    peer: /^[\w-]{32,128}$/.test(peer) ? peer : '',
  };
}

export function phoneLink(link: string): string | null {
  if (!parseLink(link)) return null;
  const q = new URLSearchParams(link.slice('ccpanel://pair?'.length));
  q.delete('peer');
  q.set('hosts', '');
  return `ccpanel://pair?${q.toString()}`;
}

export function phoneLinks(list: readonly { device: string; link: string }[]): { device: string; link: string }[] {
  const out: { device: string; link: string }[] = [];
  for (const x of list) {
    const link = DEVICE.test(x.device) ? phoneLink(x.link) : null;
    if (link !== null) out.push({ device: x.device, link });
  }
  return out;
}

export function linksAnswer(
  list: readonly { device: string; link: string }[],
  ready: boolean,
): { links: { device: string; link: string }[]; ready: boolean } {
  return { links: phoneLinks(list), ready };
}

export const mayListLinks = (o: { viaRemote: boolean }): boolean => o.viaRemote;

export const PEER_HEADER = 'x-thoth-peer';

export interface KeyRow {
  id?: unknown;
  device?: unknown;
}

export function keepKnown(
  prev: readonly { device: string; link: string }[],
  read: readonly { device: string; link: string }[],
  keys: readonly KeyRow[],
  self: string,
): { list: { device: string; link: string }[]; kept: string[] } {
  const listed = new Set(keys.map((k) => k.device).filter((d): d is string => typeof d === 'string' && d !== ''));
  const list = read.filter((x) => x.device !== self);
  const have = new Set(list.map((x) => x.device));
  const kept: string[] = [];
  for (const p of prev)
    if (p.device !== self && !have.has(p.device) && listed.has(p.device)) {
      list.push(p);
      have.add(p.device);
      kept.push(p.device);
    }
  return { list, kept };
}

export function foreignKeys(keys: readonly KeyRow[], self: string, own: string): string[] {
  if (self === '') return [];
  return keys.filter((k) => k.device === self && k.id !== own).map((k) => String(k.id));
}

export function roundResult(o: {
  prev: readonly { device: string; link: string }[];
  read: readonly { device: string; link: string }[] | null;
  keys: readonly KeyRow[];
  self: string;
  ownId: string;
  postedKey: string;
}): { foreign: string[]; list: { device: string; link: string }[] | null; kept: string[] } {
  const foreign = o.postedKey !== '' && o.postedKey === o.ownId ? foreignKeys(o.keys, o.self, o.ownId) : [];
  if (o.read === null) return { foreign, list: null, kept: [] };
  const next = keepKnown(o.prev, o.read, o.keys, o.self);
  return { foreign, ...next };
}

const DEVICE = /^[a-z\d][a-z\d-]{0,30}$/;
export const isDevice = (s: unknown): s is string => typeof s === 'string' && DEVICE.test(s);
export const remoteId = (device: string, id: string): string => `r:${device}:${id}`;
export function parseRemoteId(s: unknown): { device: string; id: string } | null {
  const m = typeof s === 'string' ? /^r:([a-z\d][a-z\d-]{0,30}):(@\d+|p-[\da-f]{16})$/.exec(s) : null;
  return m ? { device: m[1] ?? '', id: m[2] ?? '' } : null;
}
export const isRemoteId = (s: unknown): boolean => typeof s === 'string' && s.startsWith('r:');

export const ACTIONS = new Set([
  'send',
  'queue',
  'unqueue',
  'sendNow',
  'choose',
  'toggle',
  'submitAnswers',
  'interrupt',
  'permissionMode',
  'start',
  'rename',
  'close',
]);
export const READS = new Set([
  '/api/chat',
  '/api/media',
  '/api/toolResult',
  '/api/sent',
  '/api/file',
  '/api/changes',
  '/api/files',
  '/api/sessionFile',
]);
export const CHANGES_READS = new Set(['/api/changes', '/api/files', '/api/sessionFile']);

export type Decision =
  | { forward: true; device: string; path: string; body: Record<string, unknown> }
  | { forward: false; status: number; error: string };

export function decideAction(name: string, args: Record<string, unknown>): Decision {
  const rid = parseRemoteId(args['id']);
  if (!rid) return { forward: false, status: 400, error: 'No such session' };
  if (rid.id.startsWith('p-')) {
    if (name !== 'close') return { forward: false, status: 400, error: 'This session is not ready yet' };
    return { forward: true, device: rid.device, path: '/api/peerCancel', body: { requestId: rid.id.slice(2) } };
  }
  if (!ACTIONS.has(name))
    return { forward: false, status: 400, error: 'This does not work yet for a session on another computer' };
  if (Array.isArray(args['attachments']) && args['attachments'].length > 0)
    return { forward: false, status: 400, error: 'Files cannot be sent yet to a session on another computer' };
  return { forward: true, device: rid.device, path: `/api/${name}`, body: { ...args, id: rid.id } };
}

export const replyStatus = (status: number): number => (status === 200 ? 200 : status >= 500 ? 502 : 400);

const SAFE_TYPES = ['application/json', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'];
export function safeType(type: string): string {
  const bare = (type.split(/[;,]/)[0] ?? '').trim().toLowerCase();
  return SAFE_TYPES.find((t) => t === bare) ?? 'application/octet-stream';
}

export function readHeaders(type: string): Record<string, string> {
  const t = safeType(type);
  const h: Record<string, string> = {
    'Content-Type': t,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
  };
  if (t === 'application/pdf' || t === 'application/octet-stream') h['Content-Disposition'] = 'attachment';
  return h;
}

export const readStatus = (status: number): number => ([200, 304, 400, 403, 404].includes(status) ? status : 502);

export function readPath(pathname: string, query: URLSearchParams, id: string): string | null {
  if (query.has('check')) return null;
  const q = new URLSearchParams(query);
  q.set('win', id);
  q.delete('token');
  return `${pathname}?${q.toString()}`;
}

export const keysFingerprint = (keys: readonly { id?: unknown }[]): string =>
  keys
    .map((k) => (typeof k.id === 'string' ? k.id : ''))
    .toSorted()
    .join(',');

export const listenPlanFor = <T>(lan: boolean, plan: T[]): T[] => (lan ? plan : []);

const TEXT = ['name', 'folder', 'sid', 'state', 'last', 'question', 'branch', 'prompt', 'title', 'live', 'agent'];
const MAX_TEXT = 4000,
  MAX_SESSIONS = 200,
  MAX_OPTIONS = 20;
const cut = (v: unknown, n = MAX_TEXT): string => (typeof v === 'string' ? v.slice(0, n) : '');

export function cleanSession(s: Record<string, unknown>): StateSession | null {
  if (typeof s['id'] !== 'string' || !/^(@\d+|p-[\da-f]{16})$/.test(s['id'])) return null;
  const out: StateSession = { id: s['id'] };
  if (typeof s['request'] === 'string' && /^[\da-f]{16}$/.test(s['request'])) out['request'] = s['request'];
  for (const k of TEXT) if (typeof s[k] === 'string') out[k] = cut(s[k]);
  for (const k of ['index', 'activity']) if (typeof s[k] === 'number' && Number.isFinite(s[k])) out[k] = s[k];
  out['running'] = s['running'] === true;
  out['options'] = (Array.isArray(s['options']) ? s['options'] : []).slice(0, MAX_OPTIONS).flatMap((o: unknown) => {
    const x = o as { n?: unknown; label?: unknown } | null;
    return x && typeof x.n === 'number' && Number.isInteger(x.n) ? [{ n: x.n, label: cut(x.label, 300) }] : [];
  });
  const ask = s['ask'] as { tool?: unknown; detail?: unknown } | undefined;
  if (ask && typeof ask === 'object') out['ask'] = { tool: cut(ask.tool, 100), detail: cut(ask.detail, 1000) };
  const waits = s['waits'] as { kind?: unknown; text?: unknown } | undefined;
  if (waits && typeof waits === 'object' && (waits.kind === 'question' || waits.kind === 'draft'))
    out['waits'] = { kind: waits.kind, text: cut(waits.text, 300) };
  return out;
}

export interface StateSession {
  id: string;
  device?: string;
  offline?: boolean;
  [key: string]: unknown;
}

export interface PeerView {
  device: string;
  online: boolean;
  sessions: StateSession[];
  build?: Build | null;
  update?: { id: string; state: string; error: string } | null;
  transport?: 'ws' | 'http';
  tidy?: unknown;
}

export function cleanUpdate(v: unknown): { id: string; state: string; error: string } | null {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
  if (!o || typeof o['id'] !== 'string' || !/^[\da-f]{16}$/.test(o['id'])) return null;
  const state = typeof o['state'] === 'string' ? o['state'] : '';
  if (!STATES.includes(state)) return null;
  return { id: o['id'], state, error: cut(o['error'], 300) };
}

export function mergeSessions(local: readonly object[], peers: readonly PeerView[]): StateSession[] {
  const out = [...local] as StateSession[];
  for (const p of [...peers].sort((a, b) => a.device.localeCompare(b.device))) {
    if (!DEVICE.test(p.device)) continue;
    for (const s of p.sessions.slice(0, MAX_SESSIONS)) {
      if (s.device !== undefined) continue;
      const c = cleanSession(s);
      if (!c) continue;
      const row: StateSession = { ...c, id: remoteId(p.device, c.id), device: p.device, offline: !p.online };
      if (typeof c['request'] === 'string') row['preparedAs'] = remoteId(p.device, `p-${c['request']}`);
      out.push(row);
    }
  }
  return out;
}

export interface Reply {
  status: number;
  body: Buffer;
  type: string;
}

export function tunnel(link: PeerLink, cb: (err: Error | null, s?: tls.TLSSocket) => void): void {
  const ws = new WebSocket(`${link.relay.url}/phone`, {
    headers: { Authorization: `Bearer ${link.relay.id}.${link.relay.secret}` },
    handshakeTimeout: 10_000,
    perMessageDeflate: false,
  });
  let done = false;
  const finish = (err: Error | null, s?: tls.TLSSocket): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    cb(err, s);
  };
  const timer = setTimeout(() => {
    ws.terminate();
    finish(new Error('the relay tunnel did not open in 15 s'));
  }, 15_000);
  timer.unref();
  ws.once('unexpected-response', (_q, res) => {
    res.resume();
    ws.terminate();
    finish(new Error(`the relay answered ${String(res.statusCode)}`));
  });
  ws.once('error', (e) => {
    finish(e);
  });
  ws.once('open', () => {
    const raw = Relay.tunnelStream(ws);
    raw.on('error', () => {});
    const s = tls.connect({ socket: raw, rejectUnauthorized: false, servername: 'thoth' });
    s.once('error', (e: Error) => {
      finish(e);
    });
    s.once('secureConnect', () => {
      const fp = s.getPeerCertificate().fingerprint256.replaceAll(':', '').toLowerCase();
      if (fp !== link.pin) {
        s.destroy();
        ws.terminate();
        finish(new Error("the other computer's certificate does not match the pin"));
        return;
      }
      finish(null, s);
    });
  });
}

type CreateConnection = (opts: unknown, cb: (err: Error | null, s?: net.Socket) => void) => net.Socket | undefined;

function agentFor(dial: Mux.Dial): http.Agent {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2, maxFreeSockets: 1, timeout: 60_000 });
  const create: CreateConnection = (_opts, cb) => {
    dial(cb as (err: Error | null, s?: Duplex) => void);
    return undefined;
  };
  (agent as unknown as { createConnection: CreateConnection }).createConnection = create;
  return agent;
}

export interface Peer {
  device: string;
  link: string;
  view: () => PeerView;
  request: (method: string, apiPath: string, body?: unknown) => Promise<Reply>;
  openTerm: (
    win: string,
    size: { cols: number; rows: number },
    onData: (d: string) => void,
    onEnd: (error: string) => void,
  ) => Mux.Channel | string;
  pollNow: () => void;
  stop: () => void;
  error: () => string;
}

export interface PeerOptions {
  device: string;
  link: string;
  everyMs?: number;
  timeoutMs?: number;
  onChange?: () => void;
  dial?: Mux.Dial;
  olderRetryMs?: number;
  backoffMs?: readonly number[];
}

export function createPeer({
  device,
  link,
  everyMs = 1500,
  timeoutMs = 15_000,
  onChange,
  dial: dialOpt,
  olderRetryMs = Mux.LIMITS.olderRetryMs,
  backoffMs = Mux.LIMITS.backoffMs,
}: PeerOptions): Peer {
  const parsed = parseLink(link);
  const dial: Mux.Dial | null =
    dialOpt ??
    (parsed
      ? (cb) => {
          tunnel(parsed, cb);
        }
      : null);
  const agent = dial ? agentFor(dial) : null;
  const life = { stopped: false };
  const isStopped = (): boolean => life.stopped;
  let online = false,
    sessions: StateSession[] = [],
    build: Build | null = null,
    update: { id: string; state: string; error: string } | null = null,
    tidy: unknown = null,
    timer: NodeJS.Timeout | undefined,
    wsTimer: NodeJS.Timeout | undefined,
    lastKey = '',
    lastError = parsed ? '' : 'the link has no relay',
    running = false,
    transport: 'ws' | 'http' = (parsed?.peer ?? '') === '' ? 'http' : 'ws',
    conn: Mux.Conn | null = null,
    attempts = 0;

  function httpRequest(method: string, apiPath: string, data: Buffer | undefined): Promise<Reply> {
    if (!agent || !parsed) return Promise.reject(new Error(lastError));
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          agent,
          host: 'thoth',
          path: apiPath,
          method,
          timeout: timeoutMs,
          headers: {
            Authorization: `Bearer ${parsed.token}`,
            ...(parsed.peer ? { [PEER_HEADER]: parsed.peer } : {}),
            ...(data ? { 'Content-Type': 'application/json', 'Content-Length': String(data.length) } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > Mux.LIMITS.answerBytes) req.destroy(new Error('answer too large'));
            else chunks.push(c);
          });
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks),
              type: res.headers['content-type'] ?? 'application/json',
            });
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('the other computer did not answer in time')));
      req.on('error', reject);
      req.end(data);
    });
  }

  function request(method: string, apiPath: string, body?: unknown): Promise<Reply> {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    if (conn?.ready() === true && Mux.validPath(apiPath)) return conn.request(method, apiPath, data ?? Buffer.alloc(0));
    return httpRequest(method, apiPath, data);
  }

  function changed(): void {
    const key = JSON.stringify([online, sessions, build, update, tidy]);
    if (key === lastKey) return;
    lastKey = key;
    onChange?.();
  }

  function take(j: { sessions?: unknown; build?: unknown; update?: unknown; tidy?: unknown }): void {
    sessions = Array.isArray(j.sessions) ? (j.sessions as StateSession[]) : [];
    build = cleanBuild(j.build);
    update = cleanUpdate(j.update);
    tidy = j.tidy ?? null;
    online = true;
    lastError = '';
  }

  const mode = (): 'ws' | 'http' => transport;

  function openConn(): void {
    clearTimeout(wsTimer);
    if (isStopped() || !dial || !parsed || parsed.peer === '' || conn) return;
    conn = Mux.connect({
      dial,
      token: parsed.token,
      secret: parsed.peer,
      onOpen: () => {
        transport = 'ws';
        attempts = 0;
        clearTimeout(timer);
      },
      onState: (m) => {
        take(m);
        changed();
      },
      onEnd: ({ older, error }) => {
        conn = null;
        if (isStopped()) return;
        if (older) {
          transport = 'http';
          lastError = error;
          wsTimer = setTimeout(openConn, olderRetryMs);
          wsTimer.unref();
          if (!running) void poll();
          return;
        }
        if (transport === 'http') {
          wsTimer = setTimeout(openConn, olderRetryMs);
          wsTimer.unref();
          return;
        }
        online = false;
        lastError = error;
        changed();
        wsTimer = setTimeout(openConn, Mux.backoff(attempts++, backoffMs));
        wsTimer.unref();
      },
    });
  }

  async function poll(): Promise<void> {
    if (life.stopped || running || transport !== 'http') return;
    running = true;
    clearTimeout(timer);
    const before = build?.commit ?? '';
    try {
      const r = await httpRequest('GET', '/api/state', undefined);
      if (r.status !== 200) throw new Error(`the other computer answered ${String(r.status)}`);
      take(JSON.parse(r.body.toString()) as { sessions?: unknown; build?: unknown; update?: unknown; tidy?: unknown });
    } catch (e) {
      online = false;
      lastError = e instanceof Error ? e.message : String(e);
    }
    running = false;
    changed();
    if (isStopped() || mode() !== 'http') return;
    if (online && before !== '' && (build?.commit ?? '') !== before) openConn();
    timer = setTimeout(() => void poll(), online ? everyMs : Math.max(everyMs, 10_000));
    timer.unref();
  }

  if (transport === 'ws') openConn();
  else void poll();
  return {
    device,
    link,
    view: () => ({ device, online, sessions, build, update, transport, tidy }),
    request,
    openTerm: (win, size, onData, onEnd) => {
      if (conn?.ready() === true) return conn.openTerm(win, size, onData, onEnd);
      if (transport === 'http') return `${device} runs an older Thoth: update it to see its terminal here`;
      return `${device} is not connected`;
    },
    pollNow: () => {
      if (transport === 'http') setTimeout(() => void poll(), 150).unref();
    },
    stop: () => {
      life.stopped = true;
      clearTimeout(timer);
      clearTimeout(wsTimer);
      conn?.close();
      agent?.destroy();
    },
    error: () => lastError,
  };
}

export interface PeerSet {
  sync: (list: readonly { device: string; link: string }[]) => void;
  get: (device: string) => Peer | undefined;
  views: () => PeerView[];
  links: () => { device: string; link: string }[];
  stop: () => void;
}

export function createPeerSet(opts: Omit<PeerOptions, 'device' | 'link'> = {}): PeerSet {
  const peers = new Map<string, Peer>();
  return {
    sync(list) {
      const want = new Map(list.filter((x) => DEVICE.test(x.device)).map((x) => [x.device, x.link]));
      let removed = false;
      for (const [d, p] of peers) {
        if (want.get(d) !== p.link) {
          p.stop();
          peers.delete(d);
          removed = true;
        }
      }
      for (const [device, link] of want)
        if (!peers.has(device)) peers.set(device, createPeer({ ...opts, device, link }));
      if (removed) opts.onChange?.();
    },
    get: (device) => peers.get(device),
    views: () => [...peers.values()].map((p) => p.view()),
    links: () => [...peers.values()].map((p) => ({ device: p.device, link: p.link })),
    stop() {
      for (const p of peers.values()) p.stop();
      peers.clear();
    },
  };
}
