export interface SeqDiff {
  s1: number;
  e1: number;
  s2: number;
  e2: number;
}
export interface SeqResult {
  diffs: SeqDiff[];
  hitTimeout: boolean;
}
interface Seq {
  length: number;
  at(i: number): number;
}

export const DP_MAX_LINES = 1700;
export const DP_MAX_CHARS = 500;
export const MAX_COMPUTATION_MS = 5000;

const whole = (a: Seq, b: Seq, hitTimeout: boolean): SeqResult => ({
  diffs: [{ s1: 0, e1: a.length, s2: 0, e2: b.length }],
  hitTimeout,
});

export function myers(x: Seq, y: Seq, deadline: number): SeqResult {
  if (x.length === 0 || y.length === 0) return whole(x, y, false);
  const snake = (sx: number, sy: number): number => {
    while (sx < x.length && sy < y.length && x.at(sx) === y.at(sy)) {
      sx++;
      sy++;
    }
    return sx;
  };
  interface Path {
    prev: Path | null;
    x: number;
    y: number;
    length: number;
  }
  const off = x.length + y.length + 1;
  const vPos = new Int32Array(2 * off + 1);
  const pathArr: (Path | null)[] = Array.from({ length: 2 * off + 1 }, () => null);
  const V = (k: number): number => vPos[k + off] ?? 0;
  const paths = {
    get: (k: number): Path | null => pathArr[k + off] ?? null,
    set: (k: number, p: Path | null): void => {
      pathArr[k + off] = p;
    },
  };
  const setV = (k: number, v: number): void => {
    vPos[k + off] = v;
  };
  setV(0, snake(0, 0));
  paths.set(0, V(0) === 0 ? null : { prev: null, x: 0, y: 0, length: V(0) });
  let d = 0;
  let k: number;
  loop: for (;;) {
    d++;
    if (Date.now() >= deadline) return whole(x, y, true);
    const lower = -Math.min(d, y.length + (d % 2));
    const upper = Math.min(d, x.length + (d % 2));
    for (k = lower; k <= upper; k += 2) {
      const top = k === upper ? -1 : V(k + 1);
      const left = k === lower ? -1 : V(k - 1) + 1;
      const sx = Math.min(Math.max(top, left), x.length);
      const sy = sx - k;
      if (sx > x.length || sy > y.length) continue;
      const nx = snake(sx, sy);
      setV(k, nx);
      const last = sx === top ? paths.get(k + 1) : paths.get(k - 1);
      paths.set(k, nx === sx ? last : { prev: last, x: sx, y: sy, length: nx - sx });
      if (V(k) === x.length && V(k) - k === y.length) break loop;
    }
  }
  const out: SeqDiff[] = [];
  let path = paths.get(k);
  let lx = x.length;
  let ly = y.length;
  for (;;) {
    const ex = path ? path.x + path.length : 0;
    const ey = path ? path.y + path.length : 0;
    if (ex !== lx || ey !== ly) out.push({ s1: ex, e1: lx, s2: ey, e2: ly });
    if (!path) break;
    lx = path.x;
    ly = path.y;
    path = path.prev;
  }
  return { diffs: out.reverse(), hitTimeout: false };
}

export function dynamicProgramming(
  a: Seq,
  b: Seq,
  deadline: number,
  score?: (i: number, j: number) => number,
): SeqResult {
  if (a.length === 0 || b.length === 0) return whole(a, b, false);
  const n = a.length;
  const m = b.length;
  const lcs = new Float64Array(n * m);
  const dir = new Uint8Array(n * m);
  const len = new Int32Array(n * m);
  for (let i = 0; i < n; i++) {
    if (Date.now() >= deadline) return whole(a, b, true);
    for (let j = 0; j < m; j++) {
      const at = i * m + j;
      const horizontal = i === 0 ? 0 : (lcs[at - m] ?? 0);
      const vertical = j === 0 ? 0 : (lcs[at - 1] ?? 0);
      let extended = -1;
      if (a.at(i) === b.at(j)) {
        extended = i === 0 || j === 0 ? 0 : (lcs[at - m - 1] ?? 0);
        if (i > 0 && j > 0 && dir[at - m - 1] === 3) extended += len[at - m - 1] ?? 0;
        extended += score ? score(i, j) : 1;
      }
      const v = Math.max(horizontal, vertical, extended);
      if (v === extended) {
        len[at] = (i > 0 && j > 0 ? (len[at - m - 1] ?? 0) : 0) + 1;
        dir[at] = 3;
      } else if (v === horizontal) dir[at] = 1;
      else dir[at] = 2;
      lcs[at] = v;
    }
  }
  const out: SeqDiff[] = [];
  let l1 = n;
  let l2 = m;
  const report = (i: number, j: number): void => {
    if (i + 1 !== l1 || j + 1 !== l2) out.push({ s1: i + 1, e1: l1, s2: j + 1, e2: l2 });
    l1 = i;
    l2 = j;
  };
  let i = n - 1;
  let j = m - 1;
  while (i >= 0 && j >= 0) {
    const d = dir[i * m + j];
    if (d === 3) {
      report(i, j);
      i--;
      j--;
    } else if (d === 1) i--;
    else j--;
  }
  report(-1, -1);
  return { diffs: out.reverse(), hitTimeout: false };
}

const arraySeq = (v: ArrayLike<number>): Seq => ({ length: v.length, at: (i) => v[i] ?? -1 });

export interface LineChange {
  o: [number, number];
  n: [number, number];
  marks: { o: [number, number, number][]; n: [number, number, number][] };
}
export interface LineDiff {
  changes: LineChange[];
  hitTimeout: boolean;
}

export function lineDiff(
  oldLines: readonly string[],
  newLines: readonly string[],
  timeoutMs = MAX_COMPUTATION_MS,
): LineDiff {
  const deadline = Date.now() + timeoutMs;
  const hashes = new Map<string, number>();
  const hash = (s: string): number => {
    const t = s.trim();
    let h = hashes.get(t);
    if (h === undefined) {
      h = hashes.size;
      hashes.set(t, h);
    }
    return h;
  };
  const a = Int32Array.from(oldLines, hash);
  const b = Int32Array.from(newLines, hash);
  const sa = arraySeq(a);
  const sb = arraySeq(b);
  const res =
    a.length + b.length < DP_MAX_LINES
      ? dynamicProgramming(sa, sb, deadline, (i, j) => {
          const s = newLines[j] ?? '';
          return oldLines[i] === s ? (s.length === 0 ? 0.1 : 1 + Math.log(1 + s.length)) : 0.99;
        })
      : myers(sa, sb, deadline);
  const diffs: SeqDiff[] = [];
  let p1 = 0;
  let p2 = 0;
  const scanEqual = (e1: number): void => {
    for (; p1 < e1; p1++, p2++)
      if (oldLines[p1] !== newLines[p2]) diffs.push({ s1: p1, e1: p1 + 1, s2: p2, e2: p2 + 1 });
  };
  for (const d of res.diffs) {
    scanEqual(d.s1);
    diffs.push(d);
    p1 = d.e1;
    p2 = d.e2;
  }
  scanEqual(oldLines.length);
  let hitTimeout = res.hitTimeout;
  const changes = diffs.map((d): LineChange => {
    const r = res.hitTimeout ? null : charMarks(oldLines, newLines, d, deadline);
    if (r?.hitTimeout === true) hitTimeout = true;
    return { o: [d.s1, d.e1], n: [d.s2, d.e2], marks: r?.marks ?? { o: [], n: [] } };
  });
  return { changes, hitTimeout };
}

function slice(lines: readonly string[], s: number, e: number): { codes: Int32Array; pos: Int32Array[]; text: string } {
  const text = lines.slice(s, e).join('\n');
  const codes = new Int32Array(text.length);
  const line = new Int32Array(text.length);
  const col = new Int32Array(text.length);
  let l = s;
  let c = 0;
  for (let i = 0; i < text.length; i++) {
    codes[i] = text.charCodeAt(i);
    line[i] = l;
    col[i] = c;
    if (codes[i] === 10) {
      l++;
      c = 0;
    } else c++;
  }
  return { codes, pos: [line, col], text };
}

const isWord = (c: number): boolean =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c > 127;

export function joinShortMatches(diffs: readonly SeqDiff[]): SeqDiff[] {
  const out: SeqDiff[] = [];
  for (const d of diffs) {
    const last = out.at(-1);
    if (last && (d.s1 - last.e1 <= 2 || d.s2 - last.e2 <= 2)) out[out.length - 1] = { ...last, e1: d.e1, e2: d.e2 };
    else out.push({ ...d });
  }
  return out;
}

function extendToWords(d: SeqDiff, a: Int32Array, b: Int32Array): SeqDiff {
  const grow = (codes: Int32Array, s: number, e: number): [number, number] => {
    const w = (i: number): boolean => i >= 0 && i < codes.length && isWord(codes[i] ?? 0);
    let ws = s;
    let we = e;
    if (w(s - 1) && w(s)) while (w(ws - 1)) ws--;
    if (w(e - 1) && w(e)) while (w(we)) we++;
    const word = we - ws;
    const equal = word - (e - s);
    return word > e - s && equal < (word * 2) / 3 ? [ws, we] : [s, e];
  };
  const [s1, e1] = grow(a, d.s1, d.e1);
  const [s2, e2] = grow(b, d.s2, d.e2);
  return { s1, e1, s2, e2 };
}

function charMarks(
  oldLines: readonly string[],
  newLines: readonly string[],
  d: SeqDiff,
  deadline: number,
): { marks: LineChange['marks']; hitTimeout: boolean } {
  const marks: LineChange['marks'] = { o: [], n: [] };
  if (d.s1 === d.e1 || d.s2 === d.e2) return { marks, hitTimeout: false };
  const x = slice(oldLines, d.s1, d.e1);
  const y = slice(newLines, d.s2, d.e2);
  const sx = arraySeq(x.codes);
  const sy = arraySeq(y.codes);
  const r =
    x.codes.length + y.codes.length < DP_MAX_CHARS ? dynamicProgramming(sx, sy, deadline) : myers(sx, sy, deadline);
  if (r.hitTimeout) return { marks, hitTimeout: true };
  const put = (
    side: { pos: Int32Array[]; text: string },
    s: number,
    e: number,
    into: [number, number, number][],
  ): void => {
    const [line, col] = side.pos;
    if (!line || !col) return;
    let i = s;
    while (i < e) {
      const l = line[i] ?? 0;
      let j = i;
      while (j < e && line[j] === l && side.text.charCodeAt(j) !== 10) j++;
      if (j > i) into.push([l, col[i] ?? 0, (col[i] ?? 0) + (j - i)]);
      i = j === i ? j + 1 : j;
    }
  };
  for (const c of joinShortMatches(r.diffs).map((m) => extendToWords(m, x.codes, y.codes))) {
    put(x, c.s1, c.e1, marks.o);
    put(y, c.s2, c.e2, marks.n);
  }
  return { marks, hitTimeout: false };
}
