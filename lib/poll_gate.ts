export const READ_ONLY_ACTIONS: ReadonlySet<string> = new Set(['highlight', 'attachmentsExist']);

export const pollAfterAction = (name: string): boolean => !READ_ONLY_ACTIONS.has(name);

export const STUCK_MS = 30_000;

export interface Run {
  current: () => boolean;
}

export function serial(
  fn: (run: Run) => Promise<void>,
  opts: { stuckMs?: number; onStuck?: () => void } = {},
): () => Promise<void> {
  const stuckMs = opts.stuckMs ?? STUCK_MS;
  let generation = 0;
  const bounded = (): Promise<void> => {
    const mine = ++generation;
    const run: Run = { current: () => mine === generation };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        generation++;
        try {
          opts.onStuck?.();
        } catch {}
        resolve();
      }, stuckMs);
    });
    return Promise.race([fn(run), deadline]).finally(() => {
      clearTimeout(timer);
    });
  };
  const st = { isRunning: false, hasMore: false };
  const more = (): boolean => st.hasMore;
  let waiters: (() => void)[] = [];
  const loop = async (): Promise<void> => {
    st.isRunning = true;
    for (;;) {
      const done = waiters;
      waiters = [];
      st.hasMore = false;
      try {
        await bounded();
      } catch {}
      if (!more()) st.isRunning = false;
      for (const r of done) r();
      if (!st.isRunning) return;
    }
  };
  return () =>
    new Promise<void>((resolve) => {
      waiters.push(resolve);
      if (st.isRunning) st.hasMore = true;
      else void loop();
    });
}

export class Soon {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private due = Infinity;
  private readonly run: () => void;
  private readonly now: () => number;
  constructor(run: () => void, now: () => number = Date.now) {
    this.run = run;
    this.now = now;
  }
  in(ms: number): void {
    const at = this.now() + ms;
    if (this.timer !== null && at >= this.due) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.due = at;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.due = Infinity;
      this.run();
    }, ms);
  }
}

export const KEEPALIVE_MS = 5000;

export class PushGate {
  private lastKey = '';
  private lastSent = -Infinity;
  send(key: string, now: number): boolean {
    if (key === this.lastKey && now - this.lastSent < KEEPALIVE_MS) return false;
    this.lastKey = key;
    this.lastSent = now;
    return true;
  }
}
