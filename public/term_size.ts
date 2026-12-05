export interface TermSize {
  cols: number;
  rows: number;
}

export const HIDDEN_SIZE: TermSize = { cols: 120, rows: 40 };

export function termSize(shown: boolean, fitted: TermSize | undefined): TermSize {
  if (!shown || !fitted) return HIDDEN_SIZE;
  if (!Number.isFinite(fitted.cols) || !Number.isFinite(fitted.rows) || fitted.cols < 1 || fitted.rows < 1)
    return HIDDEN_SIZE;
  return { cols: fitted.cols, rows: fitted.rows };
}

export function sizeChanged(last: TermSize | undefined, next: TermSize): boolean {
  return last?.cols !== next.cols || last.rows !== next.rows;
}
