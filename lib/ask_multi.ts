import { parseScreen, type MenuOption } from './screen.ts';

export interface MenuRead {
  state: string;
  multi?: boolean;
  options: readonly Pick<MenuOption, 'n' | 'checked'>[];
}

export const REVIEW_WAIT_MS = 3000;
const POLL_MS = 150;

export function toggleKey(p: MenuRead, n: number): string {
  if (p.state !== 'needs' || p.multi !== true) throw new Error('This question is not a multi-select question');
  const o = p.options.find((x) => x.n === n);
  if (o?.checked === undefined || n < 1 || n > 9) throw new Error(`Option ${String(n)} has no box to tick`);
  return String(n);
}

export function isReview(p: MenuRead & { options: readonly Pick<MenuOption, 'n' | 'label' | 'checked'>[] }): boolean {
  return p.state === 'needs' && p.options.length === 2 && /^Submit answers\b/.test(p.options[0]?.label ?? '');
}

export interface SubmitIo {
  read: () => Promise<string>;
  send: (key: string) => Promise<void>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export async function submitAnswers(io: SubmitIo): Promise<void> {
  const first = parseScreen(await io.read());
  if (isReview(first)) {
    await io.send('Enter');
    return;
  }
  if (first.state !== 'needs' || !first.multi) throw new Error('No multi-select question is waiting');
  await io.send('Right');
  const until = io.now() + REVIEW_WAIT_MS;
  while (io.now() < until) {
    await io.sleep(POLL_MS);
    if (isReview(parseScreen(await io.read()))) {
      await io.send('Enter');
      return;
    }
  }
  throw new Error('The review page did not open; look at the session and submit there');
}
