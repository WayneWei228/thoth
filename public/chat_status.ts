export const LOADING = 'Loading conversation…';
export const MISSING = 'Session not found';
export const LOST = 'Lost connection to Thoth — retrying…';

export type PollResult = 'ok' | 'missing' | 'loading' | 'failed';

const LOST_AFTER = 2;

export class ChatStatus {
  private failures = 0;
  private answer: 'none' | 'ok' | 'missing';

  constructor(win = 'w') {
    this.answer = win === '' ? 'missing' : 'none';
  }

  record(r: PollResult): void {
    if (r === 'failed') {
      this.failures += 1;
      return;
    }
    this.failures = 0;
    if (r !== 'loading') this.answer = r;
  }

  get banner(): string {
    return this.failures >= LOST_AFTER ? LOST : '';
  }

  get placeholder(): string {
    if (this.answer === 'none') return LOADING;
    return this.answer === 'missing' ? MISSING : '';
  }
}
