export class Refresher {
  private current: AbortController | null = null;
  private readonly onBusy: (busy: boolean) => void;

  constructor(onBusy: (busy: boolean) => void) {
    this.onBusy = onBusy;
  }

  async run(read: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const wasBusy = this.current !== null;
    this.current?.abort();
    const mine = new AbortController();
    this.current = mine;
    if (!wasBusy) this.onBusy(true);
    try {
      await read(mine.signal);
    } catch {
    } finally {
      if (this.current === mine) {
        this.current = null;
        this.onBusy(false);
      }
    }
  }
}
