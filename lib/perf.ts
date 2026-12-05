import fs from 'node:fs';
import type http from 'node:http';
import { performance } from 'node:perf_hooks';

let clock: () => number = () => performance.now();
export function useClock(now: () => number): () => void {
  const prev = clock;
  clock = now;
  return () => {
    clock = prev;
  };
}

export interface PerfEvent {
  at: string;
  src: string;
  kind: string;
  ms: number;
  name?: string;
  req?: string;
  bytes?: number;
  n?: number;
  note?: string;
}

export const SLOW = { request: 300, loop: 100, poll: 400, push: 50 } as const;

const ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
let seq = 0;
export function requestId(header: unknown, now: number = Date.now()): string {
  const h: unknown = Array.isArray(header) ? (header as unknown[])[0] : header;
  if (typeof h === 'string' && ID_RE.test(h)) return h;
  seq = (seq + 1) % 1e6;
  return `s${now.toString(36)}-${seq.toString(36)}`;
}

export function endpointName(method: string, pathname: string): string {
  if (!pathname.startsWith('/api/') && !pathname.startsWith('/ws/')) return `${method} static`;
  const p = pathname.replaceAll(/\/[0-9a-f-]{16,}|\/@\d+|\/\d+/gi, '/:id').slice(0, 60);
  return `${method} ${p}`;
}

const BUCKETS = [5, 10, 25, 50, 100, 200, 400, 800, 1600, 3200, 6400, Infinity] as const;
export interface Stat {
  n: number;
  total: number;
  max: number;
  bytes: number;
  hist: number[];
}
export interface StatView {
  name: string;
  n: number;
  avg: number;
  p50: number;
  p95: number;
  max: number;
  avgBytes: number;
}
function quantile(s: Stat, q: number): number {
  const want = Math.max(1, Math.ceil(s.n * q));
  let seen = 0;
  for (const [i, c] of s.hist.entries()) {
    seen += c;
    if (seen >= want) return Math.min(BUCKETS[i] ?? s.max, s.max);
  }
  return s.max;
}

const MAX_NAMES = 300;

export class Stats {
  private readonly table = new Map<string, Stat>();
  private readonly max: number;
  constructor(max = MAX_NAMES) {
    this.max = max;
  }
  add(name: string, ms: number, bytes = 0): void {
    let s = this.table.get(name);
    if (!s) {
      if (this.table.size >= this.max) return;
      s = { n: 0, total: 0, max: 0, bytes: 0, hist: BUCKETS.map(() => 0) };
      this.table.set(name, s);
    }
    s.n++;
    s.total += ms;
    s.bytes += bytes;
    if (ms > s.max) s.max = ms;
    const i = BUCKETS.findIndex((b) => ms <= b);
    s.hist[i] = (s.hist[i] ?? 0) + 1;
  }
  view(): StatView[] {
    return [...this.table.entries()]
      .map(([name, s]) => ({
        name,
        n: s.n,
        avg: round(s.total / s.n),
        p50: round(quantile(s, 0.5)),
        p95: round(quantile(s, 0.95)),
        max: round(s.max),
        avgBytes: Math.round(s.bytes / s.n),
      }))
      .sort((a, b) => b.p95 - a.p95 || b.n - a.n);
  }
  clear(): void {
    this.table.clear();
  }
}

const round = (ms: number): number => Math.round(ms * 10) / 10;

export class PerfLog {
  private readonly ring: PerfEvent[] = [];
  private readonly file: string | null;
  private readonly opts: { maxBytes?: number; ring?: number };
  constructor(file: string | null, opts: { maxBytes?: number; ring?: number } = {}) {
    this.file = file;
    this.opts = opts;
  }
  private lines: string[] = [];
  private writing: Promise<void> | null = null;
  add(e: Omit<PerfEvent, 'at'> & { at?: string }): void {
    const ev: PerfEvent = { ...e, at: e.at ?? new Date().toISOString(), ms: round(e.ms) };
    this.ring.push(ev);
    if (this.ring.length > (this.opts.ring ?? 500)) this.ring.shift();
    if (this.file === null) return;
    if (this.lines.length < 2000) this.lines.push(JSON.stringify(ev) + '\n');
    this.writing ??= new Promise<void>((resolve) => {
      setImmediate(resolve);
    }).then(() => this.write());
  }
  private async write(): Promise<void> {
    const file = this.file;
    while (file !== null && this.lines.length) {
      const text = this.lines.join('');
      this.lines = [];
      try {
        const size = await fs.promises.stat(file).then(
          (st) => st.size,
          () => 0,
        );
        if (size > (this.opts.maxBytes ?? 512 * 1024)) await fs.promises.rename(file, `${file}.1`);
        await fs.promises.appendFile(file, text, { mode: 0o600 });
      } catch {}
    }
    this.writing = null;
  }
  async flush(): Promise<void> {
    while (this.writing) await this.writing;
  }
  recent(limit = 200): PerfEvent[] {
    if (!(limit > 0)) return [];
    return this.ring.slice(-Math.min(limit, this.ring.length));
  }
}

const SOURCES = new Set(['mac', 'web', 'ios']);
const KINDS = new Set(['hang', 'render', 'open', 'request', 'scroll', 'decode', 'longtask', 'apply', 'connect']);
const NAME_RE = /^[A-Za-z0-9 ._:/@-]{1,60}$/;
export const MAX_REPORT = 50;

export function cleanReport(body: unknown): PerfEvent[] {
  if (typeof body !== 'object' || body === null) return [];
  const b = body as { src?: unknown; events?: unknown };
  if (typeof b.src !== 'string' || !SOURCES.has(b.src) || !Array.isArray(b.events)) return [];
  const src = b.src;
  const out: PerfEvent[] = [];
  for (const raw of b.events.slice(0, MAX_REPORT)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const r = raw as Record<string, unknown>;
    const kind = r['kind'];
    const ms = r['ms'];
    if (typeof kind !== 'string' || !KINDS.has(kind)) continue;
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > 600_000) continue;
    const ev: PerfEvent = { at: new Date().toISOString(), src, kind, ms: round(ms) };
    const name = r['name'];
    if (typeof name === 'string' && NAME_RE.test(name)) ev.name = name;
    const req = r['req'];
    if (typeof req === 'string' && ID_RE.test(req)) ev.req = req;
    for (const k of ['bytes', 'n'] as const) {
      const v = r[k];
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e10) ev[k] = v;
    }
    const note = r['note'];
    if (typeof note === 'string' && NAME_RE.test(note)) ev.note = note;
    out.push(ev);
  }
  return out;
}

export function takeReport(body: unknown, sink: { stats: Stats; log: PerfLog }): number {
  const events = cleanReport(body);
  for (const e of events) {
    sink.stats.add(`${e.src} ${e.kind}${e.name === undefined ? '' : ` ${e.name}`}`, e.ms, e.bytes ?? 0);
    sink.log.add(e);
  }
  return events.length;
}

let doing = '';
let markedAt = 0;
let markedChild = 0;
let markedPrev = '';
let childMs = 0;
const spent = new Map<string, number>();
const BLAME_MS = 20;
const addOwn = (what: string, ms: number): void => {
  if (what) spent.set(what, (spent.get(what) ?? 0) + ms);
};
export function mark(what: string): void {
  markedPrev = doing;
  doing = what;
  markedAt = clock();
  markedChild = childMs;
  childMs = 0;
}
export function unmark(): void {
  const total = clock() - markedAt;
  addOwn(doing, total - childMs);
  doing = markedPrev;
  childMs = doing === '' ? 0 : markedChild + total;
}
export const current = (): string => doing;
export function during<T>(what: string, fn: () => T): T {
  const prev = doing;
  const outerChild = childMs;
  childMs = 0;
  const t0 = clock();
  doing = what;
  try {
    return fn();
  } finally {
    const total = clock() - t0;
    addOwn(what, total - childMs);
    doing = prev;
    childMs = prev === '' ? 0 : outerChild + total;
  }
}
export function blameNow(late = 0): string {
  let best = '';
  let most = Math.max(BLAME_MS, late / 2);
  for (const [k, v] of spent)
    if (v >= most) {
      best = k;
      most = v;
    }
  spent.clear();
  if (doing) return doing;
  if (!best || late <= 0) return best;
  return `${best} ${String(Math.round(most))}/${String(Math.round(late))}ms`;
}

export function watchLoop(
  onStall: (ms: number, what: string) => void,
  opts: { every?: number; limit?: number; now?: () => number } = {},
): () => void {
  const every = opts.every ?? 50;
  const limit = opts.limit ?? SLOW.loop;
  const now = opts.now ?? ((): number => clock());
  let last = now();
  const t = setInterval(() => {
    const at = now();
    const late = at - last - every;
    last = at;
    const what = blameNow(late);
    if (late > limit) onStall(late, what);
  }, every);
  t.unref();
  return () => {
    clearInterval(t);
  };
}

export function stateMessage(state: Record<string, unknown>): { key: string; msg: string } {
  const key = JSON.stringify({ type: 'state', ...state, ts: undefined });
  const ts = state['ts'];
  if (ts === undefined) return { key, msg: key };
  const tail = `"ts":${JSON.stringify(ts)}}`;
  return { key, msg: key === '{}' ? `{${tail}` : `${key.slice(0, -1)},${tail}` };
}

export class PushWatch {
  private last = '';
  total = 0;
  same = 0;
  note(key: string): boolean {
    this.total++;
    const same = key === this.last;
    if (same) this.same++;
    this.last = key;
    return same;
  }
}

export function traceRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  sink: { stats: Stats; log: PerfLog },
  via: string,
): string {
  const start = clock();
  const id = requestId(req.headers['x-thoth-req']);
  let u: URL;
  try {
    u = new URL(req.url ?? '/', 'http://x');
  } catch {
    u = new URL('http://x/(bad-url)');
  }
  const remoteRead = (u.searchParams.get('win') ?? '').startsWith('r:');
  const name = `${endpointName(req.method ?? 'GET', u.pathname)}${remoteRead ? ' peer' : ''}`;
  mark(`req ${name}`);
  res.setHeader('X-Thoth-Req', id);
  let bytes = 0;
  const writeHead = res.writeHead.bind(res) as (...a: unknown[]) => http.ServerResponse;
  const timedHead = (...a: unknown[]): http.ServerResponse => {
    if (!res.headersSent) res.setHeader('Server-Timing', `app;dur=${(clock() - start).toFixed(1)}`);
    return writeHead(...a);
  };
  res.writeHead = timedHead;
  const count = (chunk: unknown): void => {
    if (typeof chunk === 'string') bytes += Buffer.byteLength(chunk);
    else if (chunk instanceof Uint8Array) bytes += chunk.byteLength;
  };
  const write = res.write.bind(res) as (...a: unknown[]) => boolean;
  res.write = ((...a: unknown[]): boolean => {
    count(a[0]);
    return write(...a);
  }) as typeof res.write;
  const end = res.end.bind(res) as (...a: unknown[]) => http.ServerResponse;
  res.end = ((...a: unknown[]): http.ServerResponse => {
    if (typeof a[0] !== 'function') count(a[0]);
    return end(...a);
  }) as typeof res.end;
  let done = false;
  const finish = (): void => {
    if (done) return;
    done = true;
    const ms = clock() - start;
    const refused = !res.headersSent || (res.statusCode >= 400 && res.statusCode < 500);
    const key = refused ? `${req.method ?? 'GET'} (4xx) (${via})` : `${name} (${via})`;
    sink.stats.add(key, ms, bytes);
    if (ms > SLOW.request)
      sink.log.add({
        src: 'server',
        kind: 'request',
        name: `${name} (${via})`,
        ms,
        req: id,
        bytes,
        note: res.headersSent ? `status ${String(res.statusCode)}` : 'closed before answer',
      });
  };
  res.on('finish', finish);
  res.on('close', finish);
  return id;
}

export interface PerfView {
  since: string;
  pushes: { total: number; same: number };
  stats: StatView[];
  clients?: StatView[];
  recent: PerfEvent[];
}

export function perfText(v: PerfView, top = 25): string[] {
  const pad = (s: string, n: number): string => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));
  const num = (x: number): string => String(x).padStart(8);
  const pct = v.pushes.total ? Math.round((100 * v.pushes.same) / v.pushes.total) : 0;
  const out = [
    `perf since ${v.since}`,
    `state pushes: ${String(v.pushes.total)}, ${String(v.pushes.same)} with nothing new (${String(pct)}%)`,
    '',
    `${pad('name', 46)}${'count'.padStart(8)}${'p50 ms'.padStart(8)}${'p95 ms'.padStart(8)}${'max ms'.padStart(8)}${'avg B'.padStart(8)}`,
  ];
  for (const s of [...v.stats.slice(0, top), ...(v.clients ?? []).slice(0, top)])
    out.push(`${pad(s.name, 46)}${num(s.n)}${num(s.p50)}${num(s.p95)}${num(s.max)}${num(s.avgBytes)}`);
  out.push('', `slow events (newest last, ${String(Math.min(v.recent.length, 30))} of ${String(v.recent.length)}):`);
  for (const e of v.recent.slice(-30)) {
    const parts: (string | undefined)[] = [
      e.name,
      e.req === undefined ? undefined : `req ${e.req}`,
      e.n === undefined ? undefined : `n ${String(e.n)}`,
      e.bytes === undefined ? undefined : `${String(e.bytes)} B`,
      e.note,
    ];
    const extra = parts.filter((x) => x !== undefined && x !== '').join('  ');
    out.push(`${e.at} ${pad(e.src, 6)} ${pad(e.kind, 8)} ${String(Math.round(e.ms)).padStart(6)} ms  ${extra}`);
  }
  return out;
}
