interface PerfEv {
  kind: 'hang' | 'render' | 'open' | 'request' | 'apply' | 'longtask';
  ms: number;
  name?: string;
  req?: string;
  bytes?: number;
  n?: number;
  note?: string;
}

export const PERF_SLOW = { hang: 100, render: 50, request: 300 } as const;

const queue: PerfEv[] = [];
let doing = '';
let seq = 0;

export function perfMark(what: string): void {
  doing = what;
}

export function perfEvent(e: PerfEv): void {
  if (queue.length < 200) queue.push({ ...e, ms: Math.round(e.ms * 10) / 10 });
}

export function perfReqId(): string {
  seq = (seq + 1) % 1e6;
  return `web-${Date.now().toString(36)}-${seq.toString(36)}`;
}

export function serverMs(header: string | null): number | null {
  const m = /(?:^|,)\s*app;dur=([\d.]+)/.exec(header ?? '');
  return m ? Number(m[1]) : null;
}

export function pathOf(url: string): string {
  return url.split('?')[0]?.slice(0, 60) ?? '';
}

export async function timedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const req = perfReqId();
  const headers = new Headers(init.headers);
  headers.set('X-Thoth-Req', req);
  const t0 = performance.now();
  const r = await fetch(url, { ...init, headers });
  const ms = performance.now() - t0;
  if (ms > PERF_SLOW.request) {
    const srv = serverMs(r.headers.get('server-timing'));
    perfEvent({
      kind: 'request',
      ms,
      name: pathOf(url),
      req,
      ...(srv === null ? {} : { note: `server ${String(Math.round(srv))}` }),
    });
  }
  return r;
}

export function timed<T>(
  kind: 'render' | 'apply',
  name: string,
  fn: () => T,
  extra: { n?: number; bytes?: number } = {},
): T {
  const before = doing;
  perfMark(name);
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    const ms = performance.now() - t0;
    if (ms > PERF_SLOW.render) perfEvent({ kind, ms, name, ...extra });
    perfMark(before);
  }
}

let started = false;
export function startPerf(page: string): void {
  if (started) return;
  started = true;
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const late = now - last - 100;
    last = now;
    if (document.visibilityState === 'visible' && late > PERF_SLOW.hang)
      perfEvent({ kind: 'hang', ms: late, name: `${page} ${doing || 'idle'}`.slice(0, 60) });
  }, 100);
  document.addEventListener('visibilitychange', () => {
    last = performance.now();
  });
  setInterval(() => {
    flushPerf();
  }, 10_000);
  addEventListener('pagehide', () => {
    flushPerf();
  });
}

export function flushPerf(): void {
  if (!queue.length) return;
  const events = queue.splice(0, 50);
  void fetch('/api/perfReport', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ src: 'web', events }),
    keepalive: true,
  }).catch(() => undefined);
}
