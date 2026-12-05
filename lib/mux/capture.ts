import type { IBuffer, IBufferCell, IBufferLine } from '@xterm/headless';

export interface CaptureOpts {
  start?: number | undefined;
  end?: number | undefined;
  join: boolean;
  keepSpaces: boolean;
  escapes: boolean;
}

interface Attrs {
  attrs: number[];
  fg: number[];
  bg: number[];
}
const DEFAULT: Attrs = { attrs: [], fg: [39], bg: [49] };

function attrsOf(c: IBufferCell): Attrs {
  const attrs: number[] = [];
  if (c.isBold()) attrs.push(1);
  if (c.isDim()) attrs.push(2);
  if (c.isItalic()) attrs.push(3);
  if (c.isUnderline()) attrs.push(4);
  if (c.isBlink()) attrs.push(5);
  if (c.isInverse()) attrs.push(7);
  if (c.isInvisible()) attrs.push(8);
  if (c.isStrikethrough()) attrs.push(9);
  const colour = (base: number, rgb: boolean, palette: boolean, v: number): number[] => {
    if (rgb) return [base + 8, 2, (v >> 16) & 255, (v >> 8) & 255, v & 255];
    if (palette && v < 8) return [base + v];
    if (palette && v < 16) return [base + 60 + v - 8];
    if (palette) return [base + 8, 5, v];
    return [base + 9];
  };
  return {
    attrs,
    fg: colour(30, c.isFgRGB(), c.isFgPalette(), c.getFgColor()),
    bg: colour(40, c.isBgRGB(), c.isBgPalette(), c.getBgColor()),
  };
}

const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

function sgrChange(last: Attrs, next: Attrs): string {
  const reset = last.attrs.some((a) => !next.attrs.includes(a));
  const before = reset ? [] : last.attrs;
  const codes = [...(reset ? [0] : []), ...next.attrs.filter((a) => !before.includes(a))];
  let out = codes.length > 0 ? `\u001B[${codes.join(';')}m` : '';
  const lastFg = reset ? DEFAULT.fg : last.fg;
  const lastBg = reset ? DEFAULT.bg : last.bg;
  if (!same(next.fg, lastFg)) out += `\u001B[${next.fg.join(';')}m`;
  if (!same(next.bg, lastBg)) out += `\u001B[${next.bg.join(';')}m`;
  return out;
}

function lineText(
  line: IBufferLine,
  cols: number,
  escapes: boolean,
  state: { attrs: Attrs },
  keepSpaces: boolean,
): string {
  let last = -1;
  for (let x = 0; x < cols; x++) {
    const ch = line.getCell(x)?.getChars() ?? '';
    if (ch !== '' && (keepSpaces || ch.trim() !== '')) last = x;
  }
  let out = '';
  for (let x = 0; x <= last; x++) {
    const cell = line.getCell(x);
    if (!cell) break;
    if (cell.getWidth() === 0) continue;
    if (escapes) {
      const next = attrsOf(cell);
      out += sgrChange(state.attrs, next);
      state.attrs = next;
    }
    const ch = cell.getChars();
    out += ch === '' ? ' ' : ch;
  }
  return out;
}

export function capture(buf: IBuffer, rows: number, cols: number, o: CaptureOpts): string {
  const top = buf.baseY;
  const first = Math.max(0, top + Math.max(-top, o.start ?? 0));
  const lastLine = Math.min(buf.length - 1, top + Math.min(rows - 1, o.end ?? rows - 1));
  const state = { attrs: DEFAULT };
  const out: string[] = [];
  let pending = '';
  for (let y = first; y <= lastLine; y++) {
    const line = buf.getLine(y);
    if (!line) continue;
    const next = buf.getLine(y + 1);
    const joinsNext = o.join && y < lastLine && next?.isWrapped === true;
    pending += lineText(line, cols, o.escapes, state, o.keepSpaces);
    if (joinsNext) continue;
    out.push(pending);
    pending = '';
  }
  if (pending) out.push(pending);
  return out.map((l) => `${l}\n`).join('');
}
