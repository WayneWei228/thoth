import { duplexPair } from 'node:stream';
import http from 'node:http';
import type { Duplex } from 'node:stream';

import WebSocket from 'ws';

import { checkSecret } from './remote_new.ts';

export const PATH = '/ws/peer';
export const VERSION = 1;
export const SECRET_HEADER = 'x-thoth-peer';

export const LIMITS = {
  chunk: 192 * 1024,
  frame: 16 * 1024 * 1024,
  connections: 16,
  requests: 32,
  requestBytes: 40 * 1024 * 1024,
  pendingBytes: 64 * 1024 * 1024,
  answerBytes: 32 * 1024 * 1024,
  idleMs: 15_000,
  handlerMs: 12_000,
  pingMs: 30_000,
  helloMs: 10_000,
  terms: 8,
  termIn: 64 * 1024,
  termOut: 256 * 1024,
  termBuffer: 8 * 1024 * 1024,
  backoffMs: [1000, 2000, 5000, 10_000, 30_000] as readonly number[],
  olderRetryMs: 10 * 60_000,
};

export const backoff = (n: number, steps: readonly number[] = LIMITS.backoffMs): number =>
  steps[Math.min(Math.max(0, n), steps.length - 1)] ?? 30_000;

export type Msg =
  | { t: 'hello'; v: number }
  | { t: 'state'; sessions: unknown[]; build: unknown; update: unknown; tidy: unknown }
  | { t: 'req'; id: number; method: string; path: string; d: string; more: boolean }
  | { t: 'reqd'; id: number; d: string; more: boolean }
  | { t: 'res'; id: number; status: number; type: string; d: string; more: boolean }
  | { t: 'resd'; id: number; d: string; more: boolean }
  | { t: 'open'; ch: number; win: string; cols: number; rows: number }
  | { t: 'in'; ch: number; d: string }
  | { t: 'out'; ch: number; d: string }
  | { t: 'close'; ch: number; error: string };

export const termSize = (cols: unknown, rows: unknown): { cols: number; rows: number } => ({
  cols: Math.max(20, Math.min(500, Number(cols) || 120)),
  rows: Math.max(5, Math.min(200, Number(rows) || 40)),
});

const B64 = /^[\w+/=-]*$/;
const PART_CHARS = Math.ceil(LIMITS.chunk / 3) * 4;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 2 ** 31;
const isPart = (v: unknown): v is string => typeof v === 'string' && v.length <= PART_CHARS && B64.test(v);
export const validPath = (p: unknown): p is string =>
  typeof p === 'string' && p.startsWith('/api/') && p.length <= 4096 && /^[\x21-\x7e]+$/.test(p);

export function parse(raw: string): Msg | null {
  let o: Record<string, unknown>;
  try {
    const j: unknown = JSON.parse(raw);
    if (typeof j !== 'object' || j === null || Array.isArray(j)) return null;
    o = j as Record<string, unknown>;
  } catch {
    return null;
  }
  const more = o['more'] === true;
  switch (o['t']) {
    case 'hello': {
      return typeof o['v'] === 'number' ? { t: 'hello', v: o['v'] } : null;
    }
    case 'state': {
      return Array.isArray(o['sessions'])
        ? {
            t: 'state',
            sessions: o['sessions'],
            build: o['build'] ?? null,
            update: o['update'] ?? null,
            tidy: o['tidy'] ?? null,
          }
        : null;
    }
    case 'req': {
      const { id, method, path, d } = o;
      if (!isId(id) || (method !== 'GET' && method !== 'POST') || !validPath(path) || !isPart(d)) return null;
      return { t: 'req', id, method, path, d, more };
    }
    case 'reqd':
    case 'resd': {
      const { id, d } = o;
      return isId(id) && isPart(d) ? { t: o['t'], id, d, more } : null;
    }
    case 'res': {
      const { id, status, type, d } = o;
      if (!isId(id) || typeof status !== 'number' || !Number.isInteger(status) || !isPart(d)) return null;
      return { t: 'res', id, status, type: typeof type === 'string' ? type.slice(0, 200) : '', d, more };
    }
    case 'open': {
      const { ch, win } = o;
      if (!isId(ch) || typeof win !== 'string' || !/^@\d{1,9}$/.test(win)) return null;
      return { t: 'open', ch, win, ...termSize(o['cols'], o['rows']) };
    }
    case 'in':
    case 'out': {
      const { ch, d } = o;
      const max = o['t'] === 'in' ? LIMITS.termIn : LIMITS.termOut;
      return isId(ch) && typeof d === 'string' && d.length <= max ? { t: o['t'], ch, d } : null;
    }
    case 'close': {
      const { ch, error } = o;
      return isId(ch) ? { t: 'close', ch, error: typeof error === 'string' ? error.slice(0, 300) : '' } : null;
    }
    default: {
      return null;
    }
  }
}

export function pieces(text: string, n: number): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + n);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd8_00 && last <= 0xdb_ff) end--;
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

export function parts(body: Buffer, size = LIMITS.chunk): string[] {
  const out: string[] = [];
  for (let i = 0; i < body.length; i += size) out.push(body.subarray(i, i + size).toString('base64'));
  return out.length ? out : [''];
}

function sendInTurn(ws: WebSocket, msgs: readonly object[], done?: () => void, stop?: () => boolean): void {
  let i = 0;
  const next = (err?: Error): void => {
    if (err || ws.readyState !== WebSocket.OPEN || stop?.() === true) return;
    if (i >= msgs.length) {
      done?.();
      return;
    }
    ws.send(JSON.stringify(msgs[i++]), next);
  };
  next();
}

function bodyMessages(head: Record<string, unknown>, cont: string, id: number, body: Buffer): object[] {
  const ps = parts(body);
  return ps.map((d, i) =>
    i === 0 ? { ...head, id, d, more: ps.length > 1 } : { t: cont, id, d, more: i < ps.length - 1 },
  );
}

const textOf = (raw: WebSocket.RawData): string =>
  Buffer.isBuffer(raw)
    ? raw.toString()
    : Array.isArray(raw)
      ? Buffer.concat(raw).toString()
      : Buffer.from(raw).toString();

export const fromOwnComputer = (o: { viaRemote: boolean; header: unknown; secret: string }): boolean =>
  o.viaRemote && checkSecret(o.header, o.secret);

export const localPage = (o: { viaRemote: boolean; fromThisMac: boolean; headersOk: boolean }): boolean =>
  !o.viaRemote && o.fromThisMac && o.headersOk;

export const changesAllowed = (o: { viaRemote: boolean; fromThisMac: boolean; headersOk: boolean }): boolean =>
  o.viaRemote || localPage(o);

export function remoteRead(o: {
  gated: boolean;
  fromOwnComputer: boolean;
  changesOk: boolean;
}): 'loop' | 'refuse' | 'forward' {
  if (o.fromOwnComputer) return 'loop';
  if (o.gated && !o.changesOk) return 'refuse';
  return 'forward';
}

export const onlyFolder = (o: { viaRemote: boolean; fromOwnComputer: boolean; scope: string | null }): boolean =>
  (o.viaRemote && !o.fromOwnComputer) || o.scope === 'folder';

export const forwardScope = (o: { viaRemote: boolean }): 'folder' | null => (o.viaRemote ? 'folder' : null);

export function scopedReply(status: number, body: Buffer): boolean {
  if (status !== 200) return true;
  try {
    const v: unknown = JSON.parse(body.toString());
    return typeof v === 'object' && v !== null && (v as { onlyFolder?: unknown }).onlyFolder === true;
  } catch {
    return false;
  }
}

export function markScoped(v: object, onlyFolder: boolean): object {
  if (!onlyFolder) return v;
  const rest: Record<string, unknown> = { ...v };
  delete rest['root'];
  return { ...rest, onlyFolder: true };
}

export function remoteUpgrade(o: {
  pathname: string;
  header: unknown;
  secret: string;
  open: number;
}): 'refuse' | 'busy' | 'peer' | 'other' {
  if (o.pathname === '/ws/term') return 'refuse';
  if (o.pathname !== PATH) return 'other';
  if (!fromOwnComputer({ viaRemote: true, header: o.header, secret: o.secret })) return 'refuse';
  return o.open >= LIMITS.connections ? 'busy' : 'peer';
}

export interface Reply {
  status: number;
  body: Buffer;
  type: string;
}

const errorReply = (status: number, error: string): Reply => ({
  status,
  type: 'application/json',
  body: Buffer.from(JSON.stringify({ error })),
});

export function memoryRequest(
  server: http.Server,
  o: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body: Buffer;
    maxBytes?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<Reply> {
  const [mine, theirs] = duplexPair();
  server.emit('connection', theirs);
  return new Promise((resolve, reject) => {
    const max = o.maxBytes ?? LIMITS.answerBytes;
    const headers: Record<string, string> = { ...o.headers, Connection: 'close' };
    if (o.body.length) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(o.body.length);
    }
    const timer = setTimeout(() => {
      resolve(errorReply(504, 'this computer did not answer in time'));
      req.destroy();
    }, o.timeoutMs ?? LIMITS.handlerMs);
    timer.unref();
    const req = http.request(
      { createConnection: () => mine, method: o.method, path: o.path, headers, signal: o.signal },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > max) req.destroy(new Error('answer too large'));
          else chunks.push(c);
        });
        res.on('end', () => {
          clearTimeout(timer);
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks),
            type: res.headers['content-type'] ?? 'application/json',
          });
        });
        res.on('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
      },
    );
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    req.on('close', () => {
      mine.destroy();
      theirs.destroy();
    });
    req.end(o.body);
  });
}

export interface ServeOptions {
  state: () => { sessions: unknown[]; build: unknown; update: unknown; tidy?: unknown };
  request: (method: string, path: string, body: Buffer, signal: AbortSignal) => Promise<Reply>;
  valid?: () => boolean;
  termCount?: { n: number };
  openTerm?: (
    win: string,
    size: { cols: number; rows: number },
    onData: (d: string) => void,
    onEnd: (error: string) => void,
  ) => Term;
  pingMs?: number;
  idleMs?: number;
}

export interface Term {
  write: (msg: string) => void;
  close: () => void;
}

export interface Served {
  push: () => void;
  close: () => void;
}

const ownOnly = (sessions: readonly unknown[]): unknown[] =>
  sessions.filter((s) => typeof s === 'object' && s !== null && !('device' in s));

export function servePeer(ws: WebSocket, o: ServeOptions): Served {
  let lastState = '';
  const pending = new Map<
    number,
    { method: string; path: string; chunks: Buffer[]; size: number; timer: NodeJS.Timeout }
  >();
  let pendingBytes = 0;
  let busy = 0;
  let seen = Date.now();
  const pingMs = o.pingMs ?? LIMITS.pingMs;
  const idleMs = o.idleMs ?? LIMITS.idleMs;
  const abort = new AbortController();
  const ok = (): boolean => {
    if (o.valid === undefined || o.valid()) return true;
    ws.close(1008, 'new pairing token or peer secret');
    return false;
  };
  const push = (): void => {
    if (ws.readyState !== WebSocket.OPEN || !ok()) return;
    const st = o.state();
    const s = JSON.stringify({ t: 'state', ...st, sessions: ownOnly(st.sessions) });
    if (s === lastState) return;
    lastState = s;
    ws.send(s);
  };
  const answer = (id: number, r: Reply): void => {
    sendInTurn(ws, bodyMessages({ t: 'res', status: r.status, type: r.type }, 'resd', id, r.body));
  };
  const run = (id: number, method: string, path: string, body: Buffer): void => {
    if (!ok()) return;
    busy++;
    o.request(method, path, body, abort.signal).then(
      (r) => {
        busy--;
        answer(id, r);
      },
      (error: unknown) => {
        busy--;
        answer(id, errorReply(502, error instanceof Error ? error.message : String(error)));
      },
    );
  };
  const drop = (id: number): void => {
    const p = pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    pendingBytes -= p.size;
    pending.delete(id);
  };
  const expire = (id: number): NodeJS.Timeout => {
    const t = setTimeout(() => {
      drop(id);
    }, idleMs);
    t.unref();
    return t;
  };
  const terms = new Map<number, { term: Term | null }>();
  const count = o.termCount ?? { n: 0 };
  const send = (m: object): void => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };
  const forget = (ch: number): boolean => {
    if (!terms.delete(ch)) return false;
    count.n--;
    return true;
  };
  const endTerm = (ch: number, error: string, tell: boolean): void => {
    const c = terms.get(ch);
    if (!c) return;
    forget(ch);
    c.term?.close();
    if (tell) send({ t: 'close', ch, error });
  };
  const openTerm = (m: Extract<Msg, { t: 'open' }>): void => {
    if (terms.has(m.ch)) return;
    if (!o.openTerm || !ok()) {
      send({ t: 'close', ch: m.ch, error: 'This computer has no remote terminal' });
      return;
    }
    if (count.n >= LIMITS.terms) {
      send({ t: 'close', ch: m.ch, error: `At most ${String(LIMITS.terms)} terminals are open at once` });
      return;
    }
    const c: { term: Term | null } = { term: null };
    terms.set(m.ch, c);
    count.n++;
    const term = o.openTerm(
      m.win,
      { cols: m.cols, rows: m.rows },
      (d) => {
        if (terms.get(m.ch) !== c) return;
        if (ws.bufferedAmount > LIMITS.termBuffer) {
          endTerm(m.ch, 'too much output for the connection', true);
          return;
        }
        for (const p of pieces(d, LIMITS.termOut)) send({ t: 'out', ch: m.ch, d: p });
      },
      (error) => {
        if (terms.get(m.ch) !== c) return;
        forget(m.ch);
        send({ t: 'close', ch: m.ch, error });
      },
    );
    if (terms.get(m.ch) === c) c.term = term;
    else term.close();
  };

  ws.on('message', (raw, isBinary) => {
    seen = Date.now();
    const m = isBinary ? null : parse(textOf(raw));
    if (!m) return;
    if (m.t === 'open') openTerm(m);
    else if (m.t === 'in') {
      if (ok()) terms.get(m.ch)?.term?.write(m.d);
    } else if (m.t === 'close') endTerm(m.ch, '', false);
    else if (m.t === 'req') {
      if (pending.has(m.id)) return;
      if (pending.size + busy >= LIMITS.requests) {
        answer(m.id, errorReply(429, 'Too many requests at once'));
        return;
      }
      const first = Buffer.from(m.d, 'base64');
      if (!m.more) {
        run(m.id, m.method, m.path, first);
        return;
      }
      pending.set(m.id, { method: m.method, path: m.path, chunks: [first], size: first.length, timer: expire(m.id) });
      pendingBytes += first.length;
    } else if (m.t === 'reqd') {
      const p = pending.get(m.id);
      if (!p) return;
      const part = Buffer.from(m.d, 'base64');
      if (p.size + part.length > LIMITS.requestBytes || pendingBytes + part.length > LIMITS.pendingBytes) {
        drop(m.id);
        answer(m.id, errorReply(413, 'Request too large'));
        return;
      }
      p.size += part.length;
      pendingBytes += part.length;
      p.chunks.push(part);
      clearTimeout(p.timer);
      if (m.more) {
        p.timer = expire(m.id);
        return;
      }
      const body = Buffer.concat(p.chunks);
      drop(m.id);
      run(m.id, p.method, p.path, body);
    }
  });
  ws.on('ping', () => {
    seen = Date.now();
  });
  const timer = setInterval(() => {
    if (Date.now() - seen > 2 * pingMs) ws.terminate();
    else ok();
  }, pingMs);
  timer.unref();
  ws.on('close', () => {
    clearInterval(timer);
    abort.abort();
    for (const id of [...pending.keys()]) drop(id);
    for (const ch of [...terms.keys()]) endTerm(ch, '', false);
  });
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'hello', v: VERSION }));
  push();
  return {
    push,
    close: () => {
      ws.close();
    },
  };
}

export interface Page {
  write: (d: string) => void;
  close: () => void;
  onMessage: (fn: (msg: string) => void) => void;
  onClose: (fn: () => void) => void;
}

export function createRemoteTerms(peer: (device: string) => { openTerm: Conn['openTerm'] } | undefined): {
  open: (page: Page, device: string, win: string, size: { cols: number; rows: number }) => void;
  count: () => number;
} {
  const open = new Set<Page>();
  return {
    count: () => open.size,
    open: (page, device, win, size) => {
      const refuse = (why: string): void => {
        page.write(`\r\n\u001B[2m${why}\u001B[0m\r\n`);
        page.close();
      };
      const p = peer(device);
      if (!p) {
        refuse(`${device} is not one of your computers`);
        return;
      }
      if (open.size >= LIMITS.terms) {
        refuse(`At most ${String(LIMITS.terms)} terminals of other computers are open at once`);
        return;
      }
      const ch = p.openTerm(win, size, page.write, (error) => {
        if (error) refuse(error);
        else page.close();
      });
      if (typeof ch === 'string') {
        refuse(ch);
        return;
      }
      open.add(page);
      page.onMessage((msg) => {
        ch.send(msg);
      });
      page.onClose(() => {
        open.delete(page);
        ch.close();
      });
    },
  };
}

export type Dial = (cb: (err: Error | null, s?: Duplex) => void) => void;

export interface ConnectOptions {
  dial: Dial;
  token: string;
  secret: string;
  onState: (m: Extract<Msg, { t: 'state' }>) => void;
  onOpen: () => void;
  onEnd: (o: { older: boolean; error: string }) => void;
  pingMs?: number;
  helloMs?: number;
  idleMs?: number;
}

export interface Channel {
  send: (msg: string) => void;
  close: () => void;
}

export interface Conn {
  ready: () => boolean;
  request: (method: string, path: string, body: Buffer) => Promise<Reply>;
  openTerm: (
    win: string,
    size: { cols: number; rows: number },
    onData: (d: string) => void,
    onEnd: (error: string) => void,
  ) => Channel | string;
  close: () => void;
}

interface Waiting {
  resolve: (r: Reply) => void;
  reject: (e: Error) => void;
  head: Omit<Reply, 'body'> | null;
  chunks: Buffer[];
  size: number;
  timer: NodeJS.Timeout | undefined;
}

export function connect(o: ConnectOptions): Conn {
  let ws: WebSocket | null = null;
  let hello = false,
    ended = false,
    closed = false,
    nextId = 1;
  const waiting = new Map<number, Waiting>();
  const channels = new Map<number, { onData: (d: string) => void; onEnd: (error: string) => void }>();
  let nextCh = 1;
  const timers: NodeJS.Timeout[] = [];
  const end = (older: boolean, error: string): void => {
    if (ended) return;
    ended = true;
    for (const t of timers) clearTimeout(t);
    for (const c of channels.values()) c.onEnd(error || 'the connection closed');
    channels.clear();
    for (const w of waiting.values()) {
      clearTimeout(w.timer);
      w.reject(new Error(error || 'the connection closed'));
    }
    waiting.clear();
    ws?.terminate();
    o.onEnd({ older, error });
  };
  const idleMs = o.idleMs ?? LIMITS.idleMs;
  const fail = (id: number, error: string): void => {
    const w = waiting.get(id);
    if (!w) return;
    clearTimeout(w.timer);
    waiting.delete(id);
    w.reject(new Error(error));
  };
  const arm = (id: number): NodeJS.Timeout => {
    const t = setTimeout(() => {
      fail(id, 'the other computer did not answer in time');
    }, idleMs);
    t.unref();
    return t;
  };

  o.dial((err, stream) => {
    if (closed) {
      stream?.destroy();
      end(false, 'closed');
      return;
    }
    if (err || !stream) {
      end(false, err?.message ?? 'no connection');
      return;
    }
    const sock = new WebSocket(`ws://thoth${PATH}`, {
      createConnection: () => stream as never,
      headers: { Authorization: `Bearer ${o.token}`, [SECRET_HEADER]: o.secret },
      perMessageDeflate: false,
      maxPayload: LIMITS.frame,
      handshakeTimeout: o.helloMs ?? LIMITS.helloMs,
    });
    ws = sock;
    let opened = false;
    sock.on('unexpected-response', (_q, res) => {
      res.resume();
      end(res.statusCode !== 503, `the other computer answered ${String(res.statusCode)} to ${PATH}`);
    });
    sock.on('error', (e) => {
      end(false, e.message);
    });
    sock.on('open', () => {
      opened = true;
      const t = setTimeout(() => {
        if (!hello) end(false, 'no hello');
      }, o.helloMs ?? LIMITS.helloMs);
      t.unref();
      timers.push(t);
      let pong = true;
      const ping = setInterval(() => {
        if (!pong) {
          end(false, 'the connection stopped answering');
          return;
        }
        pong = false;
        sock.ping();
      }, o.pingMs ?? LIMITS.pingMs);
      ping.unref();
      sock.on('pong', () => {
        pong = true;
      });
      sock.on('close', () => {
        clearInterval(ping);
      });
    });
    sock.on('close', (code) => {
      if (!hello && opened && code === 1005) end(true, 'closed before hello: an older Thoth');
      else end(false, hello ? 'the connection closed' : `closed before hello (${String(code)})`);
    });
    sock.on('message', (raw, isBinary) => {
      const m = isBinary ? null : parse(textOf(raw));
      if (!m) return;
      if (m.t === 'hello') {
        if (m.v !== VERSION) end(true, `the other computer speaks peer protocol ${String(m.v)}`);
        else if (!hello) {
          hello = true;
          o.onOpen();
        }
        return;
      }
      if (!hello) return;
      if (m.t === 'state') {
        o.onState(m);
        return;
      }
      if (m.t === 'out') {
        channels.get(m.ch)?.onData(m.d);
        return;
      }
      if (m.t === 'close') {
        const c = channels.get(m.ch);
        channels.delete(m.ch);
        c?.onEnd(m.error);
        return;
      }
      if (m.t !== 'res' && m.t !== 'resd') return;
      const w = waiting.get(m.id);
      if (!w || (m.t === 'res') === (w.head !== null)) return;
      if (m.t === 'res') w.head = { status: m.status, type: m.type || 'application/json' };
      const part = Buffer.from(m.d, 'base64');
      w.size += part.length;
      clearTimeout(w.timer);
      if (w.size > LIMITS.answerBytes) {
        fail(m.id, 'answer too large');
        return;
      }
      w.chunks.push(part);
      if (m.more) {
        w.timer = arm(m.id);
        return;
      }
      waiting.delete(m.id);
      w.resolve({ ...(w.head ?? { status: 0, type: '' }), body: Buffer.concat(w.chunks) });
    });
  });

  return {
    ready: () => hello && !ended,
    request: (method, path, body) =>
      new Promise((resolve, reject) => {
        const sock = ws;
        if (!hello || ended || !sock) {
          reject(new Error('not connected'));
          return;
        }
        if (!validPath(path)) {
          reject(new Error('not an API path'));
          return;
        }
        if (waiting.size >= LIMITS.requests) {
          reject(new Error('too many requests at once'));
          return;
        }
        if (body.length > LIMITS.requestBytes) {
          reject(new Error('request too large'));
          return;
        }
        const id = nextId++;
        waiting.set(id, { resolve, reject, head: null, chunks: [], size: 0, timer: undefined });
        sendInTurn(
          sock,
          bodyMessages({ t: 'req', method, path }, 'reqd', id, body),
          () => {
            const w = waiting.get(id);
            if (w?.head === null) w.timer = arm(id);
          },
          () => !waiting.has(id),
        );
      }),
    openTerm: (win, size, onData, onEnd) => {
      const sock = ws;
      if (!hello || ended || !sock) return 'not connected';
      if (!/^@\d{1,9}$/.test(win)) return 'no such window';
      if (channels.size >= LIMITS.terms) return `At most ${String(LIMITS.terms)} terminals are open at once`;
      const ch = nextCh++;
      channels.set(ch, { onData, onEnd });
      const send = (m: object): void => {
        if (sock.readyState === WebSocket.OPEN && channels.has(ch)) sock.send(JSON.stringify(m));
      };
      send({ t: 'open', ch, win, ...termSize(size.cols, size.rows) });
      return {
        send: (msg) => {
          for (const p of pieces(msg, LIMITS.termIn)) send({ t: 'in', ch, d: p });
        },
        close: () => {
          send({ t: 'close', ch });
          channels.delete(ch);
        },
      };
    },
    close: () => {
      closed = true;
      end(false, 'closed');
    },
  };
}
