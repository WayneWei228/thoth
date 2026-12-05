export interface ForkSteps {
  read: () => Promise<string>;
  count: (screen: string) => number;
  ready?: (screen: string) => boolean;
  deliver: () => Promise<void>;
  close: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  limitMs?: number;
  everyMs?: number;
}

async function screenWhen(
  { read, sleep, now }: Pick<ForkSteps, 'read' | 'sleep' | 'now'>,
  test: (screen: string) => boolean,
  end: number,
  everyMs: number,
): Promise<string | null> {
  for (;;) {
    const screen = await read();
    if (test(screen)) return screen;
    if (now() >= end) return null;
    await sleep(everyMs);
  }
}

export async function forkInWindow(steps: ForkSteps): Promise<boolean> {
  const { count, ready = () => true, deliver, close, now, limitMs = 50_000, everyMs = 500 } = steps;
  const end = now() + limitMs;
  let done = false;
  try {
    const first = await screenWhen(steps, ready, end, everyMs);
    if (first !== null) {
      const before = count(first);
      await deliver();
      done = (await screenWhen(steps, (s) => count(s) > before, end, everyMs)) !== null;
    }
  } catch (error) {
    await close();
    throw error;
  }
  if (!done) await close();
  return done;
}
