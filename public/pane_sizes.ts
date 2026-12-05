export const FILES_MIN = 140;
export const DIFF_MIN = 320;
export const NUM_W = 52;
const INLINE_NUM_W = 92;
export const CODE_MIN = 80;
const LINE_END = 40;

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

export function storedSize(text: string | null, max: number): number | null {
  if (text === null || text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 && n <= max ? n : null;
}

export function filesWidth(want: number, total: number): number {
  const lo = Math.min(FILES_MIN, Math.max(0, total) / 2);
  const hi = Math.max(lo, total - DIFF_MIN);
  return Math.round(clamp(want, lo, hi));
}

export interface SplitWidths {
  at: number;
  old: number;
  new: number;
}

export function splitWidths(ratio: number | null, width: number): SplitWidths {
  const w = Math.max(0, width);
  const lo = NUM_W + CODE_MIN;
  const at = Math.round(w < 2 * lo ? w / 2 : clamp((ratio ?? 0.5) * w, lo, w - lo));
  return { at, old: Math.max(0, at - NUM_W), new: Math.max(0, w - at - NUM_W) };
}

export function ratioAt(x: number, width: number): number {
  const lo = NUM_W + CODE_MIN;
  if (width < 2 * lo) return 0.5;
  return clamp(x, lo, width - lo) / width;
}

export function scrollRange(
  split: boolean,
  width: number,
  ratio: number | null,
  ch: number,
  maxOld: number,
  maxNew: number,
): number {
  const need = (chars: number, room: number): number => (chars > 0 ? chars * ch + LINE_END - room : 0);
  if (!split) return Math.max(0, need(Math.max(maxOld, maxNew), width - INLINE_NUM_W));
  const s = splitWidths(ratio, width);
  return Math.max(0, need(maxOld, s.old), need(maxNew, s.new));
}
