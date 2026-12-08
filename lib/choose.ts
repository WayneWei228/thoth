export const TICK_MS = 80;
export const SETTLE_MS = 250;
export const STABLE_MS = 120;
export const RESEND_MS = 600;
export const GIVE_UP_MS = 8000;

export const AFTER_ENTER_MS = 1000;
export const tooSoonAfterEnter = (lastEnterAt: number | undefined, now: number): boolean =>
  lastEnterAt !== undefined && now - lastEnterAt < AFTER_ENTER_MS;

export interface MenuRead {
  selected: number;
  menu: string;
  ns: number[];
}

export interface Job {
  target: number;
  menu: string;
  enterAt: number;
  deadline: number;
  maxKeys: number;
  keys: number;
  resent: boolean;
  lastKeyAt: number;
  seenSel: number;
  seenSince: number;
}

export type Step =
  { do: 'wait' } | { do: 'keys'; key: 'Up' | 'Down'; count: number } | { do: 'enter' } | { do: 'giveup'; why: string };

export type Result = { chosen: true } | { chosen: false; why: string };

export function newJob(target: number, read: MenuRead, now: number, enterAt: number, lastKeyAt = -Infinity): Job {
  return {
    target,
    menu: read.menu,
    enterAt,
    deadline: now + GIVE_UP_MS,
    maxKeys: Math.max(4, read.ns.length * 4),
    keys: 0,
    resent: lastKeyAt !== -Infinity,
    lastKeyAt,
    seenSel: read.selected,
    seenSince: now,
  };
}

export function step(job: Job, read: MenuRead | null, now: number): { job: Job; step: Step } {
  const j = { ...job };
  const give = (why: string): { job: Job; step: Step } => ({ job: j, step: { do: 'giveup', why } });
  if (now >= j.deadline) return give('The menu did not move to that option, so nothing was chosen.');
  const here = read !== null && read.menu === j.menu && read.ns.includes(j.target) && read.ns.includes(read.selected);
  if (!here) return give('The menu is gone, so nothing was chosen.');
  if (read.selected !== j.seenSel || j.seenSince < j.lastKeyAt) {
    j.seenSel = read.selected;
    j.seenSince = now;
  }
  const first = j.lastKeyAt === -Infinity;
  const quiet = now - j.lastKeyAt;
  const stable = now - j.seenSince >= STABLE_MS;
  if (read.selected === j.target) {
    const settle = j.resent ? RESEND_MS : SETTLE_MS;
    const hold = j.resent ? RESEND_MS : STABLE_MS;
    if (!first && (quiet < settle || now - j.seenSince < hold)) return { job: j, step: { do: 'wait' } };
    if (now < j.enterAt) return { job: j, step: { do: 'wait' } };
    return { job: j, step: { do: 'enter' } };
  }
  if (!first && (quiet < RESEND_MS || !stable)) return { job: j, step: { do: 'wait' } };
  const delta = read.ns.indexOf(j.target) - read.ns.indexOf(read.selected);
  const count = Math.abs(delta);
  if (j.keys + count > j.maxKeys) return give('The menu did not move to that option, so nothing was chosen.');
  if (!first) j.resent = true;
  j.keys += count;
  j.lastKeyAt = now;
  return { job: j, step: { do: 'keys', key: delta > 0 ? 'Down' : 'Up', count } };
}

export const keyFor = (key: 'Up' | 'Down' | 'Enter', keys?: { prev: string; next: string }): string =>
  keys === undefined || key === 'Enter' ? key : key === 'Up' ? keys.prev : keys.next;

export interface IO {
  read(): Promise<MenuRead | null>;
  send(key: 'Up' | 'Down' | 'Enter', count: number, alive: () => boolean): Promise<void>;
  now(): number;
  later(fn: () => Promise<void>, ms: number): void;
  enterTaken?: () => boolean;
}

export function start(io: IO, job0: Job, done: (r: Result) => void): { first: Promise<void>; cancel(): void } {
  let job = job0;
  let over = false;
  const isOver = (): boolean => over;
  const end = (r: Result): void => {
    if (over) return;
    over = true;
    done(r);
  };
  const tick = async (): Promise<void> => {
    if (isOver()) return;
    let read: MenuRead | null;
    try {
      read = await io.read();
    } catch {
      read = null;
    }
    if (isOver()) return;
    const r = step(job, read, io.now());
    job = r.job;
    const s = r.step;
    if (s.do === 'giveup') {
      end({ chosen: false, why: s.why });
      return;
    }
    if (s.do === 'enter') {
      if (io.enterTaken?.() === true) {
        end({ chosen: false, why: 'Another choice was just sent to this menu.' });
        return;
      }
      over = true;
      try {
        await io.send('Enter', 1, () => true);
        done({ chosen: true });
      } catch (e) {
        done({ chosen: false, why: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    if (s.do === 'keys') {
      try {
        await io.send(s.key, s.count, () => !isOver());
      } catch (e) {
        end({ chosen: false, why: e instanceof Error ? e.message : String(e) });
        return;
      }
      job = { ...job, lastKeyAt: io.now() };
    }
    if (!isOver()) io.later(tick, TICK_MS);
  };
  return {
    first: tick(),
    cancel: () => {
      end({ chosen: false, why: 'cancelled' });
    },
  };
}
