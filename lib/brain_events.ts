import { WebSocket } from 'ws';

export interface EventsTarget {
  url: URL;
  token: string;
}

export const REFUSED_MS = 10 * 60_000;
const DEAD_MS = 75_000;

export function eventsUrl(base: URL): string {
  const u = new URL('/api/events', base);
  u.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

export function parseDevices(text: string): unknown[] | null {
  try {
    const m = JSON.parse(text) as { type?: unknown; devices?: unknown };
    return m.type === 'devices' && Array.isArray(m.devices) ? m.devices : null;
  } catch {
    return null;
  }
}

export function retryAfter(fails: number, status?: number): number {
  if (status !== undefined && [400, 401, 403, 404].includes(status)) return REFUSED_MS;
  return Math.min(30_000, 1000 * 2 ** fails);
}

export class BrainEvents {
  private ws: WebSocket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private dead: NodeJS.Timeout | null = null;
  private fails = 0;
  private on = false;
  private readonly o: {
    target: () => EventsTarget | null;
    onDevices: (list: unknown[]) => void;
    onRefused?: () => void;
    log: (msg: string) => void;
    retry?: (fails: number, status?: number) => number;
    deadMs?: number;
  };
  constructor(o: BrainEvents['o']) {
    this.o = o;
  }

  start(): void {
    this.stop();
    this.on = true;
    this.fails = 0;
    this.connect();
  }

  stop(): void {
    this.on = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.dead) clearTimeout(this.dead);
    this.timer = this.dead = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.removeAllListeners();
      ws.on('error', () => undefined);
      ws.terminate();
    }
  }

  private connect(): void {
    const t = this.o.target();
    if (!this.on || !t) return;
    const ws = new WebSocket(eventsUrl(t.url), { headers: { Authorization: `Bearer ${t.token}` } });
    this.ws = ws;
    let status: number | undefined;
    const alive = (): void => {
      if (this.dead) clearTimeout(this.dead);
      this.dead = setTimeout(() => {
        ws.terminate();
      }, this.o.deadMs ?? DEAD_MS);
      this.dead.unref();
    };
    alive();
    ws.on('open', () => {
      this.fails = 0;
      alive();
      this.o.log(`connected to ${t.url.host}`);
    });
    ws.on('ping', alive);
    ws.on('message', (data: Buffer) => {
      alive();
      const list = parseDevices(data.toString());
      if (list) this.o.onDevices(list);
    });
    ws.on('unexpected-response', (_req, res) => {
      status = res.statusCode;
      this.o.log(`the brain at ${t.url.host} refused the event connection (${String(status)})`);
      if (status === 401) this.o.onRefused?.();
      ws.terminate();
    });
    ws.on('error', () => undefined);
    ws.on('close', () => {
      if (this.ws !== ws || !this.on) return;
      if (this.dead) clearTimeout(this.dead);
      this.ws = null;
      const wait = (this.o.retry ?? retryAfter)(this.fails++, status);
      this.timer = setTimeout(() => {
        this.connect();
      }, wait);
      this.timer.unref();
    });
  }
}
