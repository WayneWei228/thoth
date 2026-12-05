export interface Change {
  o: [number, number];
  n: [number, number];
  marks: { o: [number, number, number][]; n: [number, number, number][] };
}

export const CONTEXT = 3;
export const MIN_HIDDEN = 3;
export const REVEAL = 20;

export interface Region {
  o: number;
  n: number;
  len: number;
  top: number;
  bottom: number;
}

export function regions(changes: readonly Change[], oldCount: number, newCount: number): Region[] {
  const out: Region[] = [];
  let o = 0;
  let n = 0;
  const equal = (eo: number): void => {
    const len = eo - o;
    const atStart = o === 0;
    const atEnd = eo === oldCount && n + len === newCount;
    if ((atStart || atEnd) && len >= CONTEXT + MIN_HIDDEN)
      out.push({ o, n, len, top: atStart ? 0 : CONTEXT, bottom: atEnd ? 0 : CONTEXT });
    else if (len >= 2 * CONTEXT + MIN_HIDDEN) out.push({ o, n, len, top: CONTEXT, bottom: CONTEXT });
  };
  for (const c of changes) {
    equal(c.o[0]);
    o = c.o[1];
    n = c.n[1];
  }
  equal(oldCount);
  return out;
}

export function reveal(r: Region, how: 'top' | 'bottom' | 'all'): Region {
  if (how === 'all') return { ...r, top: r.len, bottom: 0 };
  const hidden = r.len - r.top - r.bottom;
  const more = Math.min(REVEAL, hidden);
  return how === 'top' ? { ...r, top: r.top + more } : { ...r, bottom: r.bottom + more };
}
export const hiddenCount = (r: Region): number => Math.max(0, r.len - r.top - r.bottom);

export interface ViewRow {
  k: ' ' | '-' | '+' | 'x' | 'fold';
  o: number;
  n: number;
  fold?: number;
  start?: true;
}

export function viewRows(
  changes: readonly Change[],
  regs: readonly Region[],
  oldCount: number,
  split: boolean,
): ViewRow[] {
  const rows: ViewRow[] = [];
  let o = 0;
  let n = 0;
  let ri = 0;
  const equal = (eo: number): void => {
    const r = regs[ri];
    const folded = r !== undefined && r.o === o ? r : undefined;
    const len = eo - o;
    for (let i = 0; i < len; i++) {
      if (folded && i === folded.top && hiddenCount(folded) > 0) {
        rows.push({ k: 'fold', o: o + i, n: n + i, fold: ri });
        i = folded.len - folded.bottom - 1;
        continue;
      }
      rows.push({ k: ' ', o: o + i, n: n + i });
    }
    if (folded) ri++;
    o = eo;
    n += len;
  };
  for (const c of changes) {
    equal(c.o[0]);
    const dl = c.o[1] - c.o[0];
    const al = c.n[1] - c.n[0];
    const first = rows.length;
    if (split)
      for (let i = 0; i < Math.max(dl, al); i++)
        rows.push({
          k: i < dl && i < al ? 'x' : i < dl ? '-' : '+',
          o: i < dl ? c.o[0] + i : -1,
          n: i < al ? c.n[0] + i : -1,
        });
    else {
      for (let i = 0; i < dl; i++) rows.push({ k: '-', o: c.o[0] + i, n: -1 });
      for (let i = 0; i < al; i++) rows.push({ k: '+', o: -1, n: c.n[0] + i });
    }
    const head = rows[first];
    if (head) head.start = true;
    o = c.o[1];
    n = c.n[1];
  }
  equal(oldCount);
  return rows;
}

export const OVERSCAN = 10;
export function visibleRange(scrollTop: number, height: number, rowHeight: number, total: number): [number, number] {
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN);
  const last = Math.min(total, Math.ceil((scrollTop + height) / rowHeight) + OVERSCAN);
  return [first, Math.max(first, last)];
}

export const STOP_RENDERING_AFTER = 10_000;

const esc = (s: string): string => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function lineHtml(
  text: string,
  colors: readonly number[] | undefined,
  marks: readonly [number, number][],
  full: boolean,
): string {
  const end = full ? text.length : Math.min(text.length, STOP_RENDERING_AFTER);
  const cuts = new Set<number>([0, end]);
  const pieces: [number, number, number][] = [];
  let at = 0;
  for (let i = 0; colors && i + 1 < colors.length; i += 2) {
    const len = colors[i] ?? 0;
    pieces.push([at, at + len, colors[i + 1] ?? 0]);
    at += len;
  }
  if (at < text.length) pieces.push([at, text.length, 0]);
  for (const [s, e] of pieces) cuts.add(s).add(e);
  for (const [s, e] of marks) cuts.add(s).add(e);
  const points = [...cuts].filter((c) => c <= end).sort((a, b) => a - b);
  let html = '';
  let pi = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const s = points[i] ?? 0;
    const e = points[i + 1] ?? 0;
    if (e <= s) continue;
    while (pi < pieces.length && (pieces[pi]?.[1] ?? 0) <= s) pi++;
    const color = pieces[pi]?.[2] ?? 0;
    const marked = marks.some(([a, b]) => s >= a && s < b);
    const cls = `p${String(color)}${marked ? ' w' : ''}`;
    html += `<span class="${cls}">${esc(text.slice(s, e))}</span>`;
  }
  if (end < text.length)
    html += `<button type="button" class="more" data-act="more">… ${String(text.length - end)} more characters</button>`;
  return html;
}

export const fileKey = (
  f: { status: string; oldPath?: string; added: number | null; removed: number | null } | undefined,
): string =>
  f === undefined ? '' : `${f.status}\u0000${f.oldPath ?? ''}\u0000${String(f.added)}\u0000${String(f.removed)}`;
