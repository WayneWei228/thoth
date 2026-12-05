import {
  fileKey,
  hiddenCount,
  lineHtml,
  regions,
  reveal,
  viewRows,
  visibleRange,
  type Change,
  type Region,
  type ViewRow,
} from './diff_rows.js';
import { STATUS_WORD, listSummary, tabStops } from './file_list.js';
import { filesWidth, ratioAt, scrollRange, splitWidths, storedSize } from './pane_sizes.js';
import { Refresher } from './refresh.js';

type Status = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied' | 'typechange';
interface ChangedFile {
  path: string;
  oldPath?: string;
  status: Status;
  added: number | null;
  removed: number | null;
  untracked?: boolean;
}
interface ChangeList {
  git: boolean;
  why?: string;
  error?: string;
  branch?: string;
  base?: { sha: string; ref: string };
  files?: ChangedFile[];
  truncated?: boolean;
  total?: number;
}
interface FileDiff {
  error?: string;
  path?: string;
  status?: Status;
  binary?: boolean;
  tooLarge?: boolean;
  hidden?: boolean;
  old?: string[];
  new?: string[];
  changes?: Change[];
  colors?: { palette: [string, string][]; old: number[][]; new: number[][] };
  hitTimeout?: boolean;
  noNewlineAtEnd?: 'old' | 'new';
}
type Layout = 'split' | 'inline';

const SPLIT_MIN_WIDTH = 900;
const ROW_H = 19;

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const win = new URLSearchParams(location.search).get('win') ?? '';
const scroller = $('diff-body');
let files: ChangedFile[] = [];
let current = '';
let diff: FileDiff | null = null;
let regs: Region[] = [];
let rows: ViewRow[] = [];
let starts: number[] = [];
let changeAt = -1;
let chosenLayout: Layout | null = readLayout();
let split = false;
const fullLines = new Set<string>();
const shown = new Map<number, HTMLElement>();
let layer: HTMLElement | null = null;
let marksOld = new Map<number, [number, number][]>();
let marksNew = new Map<number, [number, number][]>();

function readLayout(): Layout | null {
  try {
    const v = localStorage.getItem('thoth.changes.layout');
    return v === 'split' || v === 'inline' ? v : null;
  } catch {
    return null;
  }
}
function saveLayout(v: Layout): void {
  try {
    localStorage.setItem('thoth.changes.layout', v);
  } catch {}
}

function readSize(key: string, max: number): number | null {
  try {
    return storedSize(localStorage.getItem(key), max);
  } catch {
    return null;
  }
}
function saveSize(key: string, v: number | null): void {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(v));
  } catch {}
}
const FILES_KEY = 'thoth.changes.files';
const SPLIT_KEY = 'thoth.changes.split';
const pageMain = document.querySelector('main') as HTMLElement;
let filesWant = readSize(FILES_KEY, 100_000);
let splitRatio = readSize(SPLIT_KEY, 1);

function applyFiles(): void {
  if (filesWant === null) pageMain.style.removeProperty('--files-w');
  else pageMain.style.setProperty('--files-w', `${String(filesWidth(filesWant, pageMain.clientWidth))}px`);
}

function applySplit(): void {
  const on = split && layer !== null;
  const line = $('split-sash');
  line.classList.toggle('hidden', !on);
  if (!on) return;
  const s = splitWidths(splitRatio, scroller.clientWidth);
  line.style.setProperty('--split-at', `${String(s.at)}px`);
  if (splitRatio === null) scroller.style.removeProperty('--old-w');
  else scroller.style.setProperty('--old-w', `${String(s.old)}px`);
}

const layoutNow = (): Layout => chosenLayout ?? (scroller.clientWidth > SPLIT_MIN_WIDTH ? 'split' : 'inline');

function statusLetter(s: Status): HTMLElement {
  const e = el('span', 'st', STATUS_LETTER[s]);
  e.title = STATUS_WORD[s];
  e.setAttribute('role', 'img');
  e.setAttribute('aria-label', STATUS_WORD[s]);
  return e;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const STATUS_LETTER: Record<Status, string> = {
  added: 'A',
  deleted: 'D',
  modified: 'M',
  renamed: 'R',
  copied: 'C',
  typechange: 'T',
};

function paletteCss(palette: readonly [string, string][]): void {
  const safe = (c: string): string => (/^#[0-9a-f]{3,8}$/i.test(c) ? c : 'inherit');
  let light = '';
  let dark = '';
  palette.forEach(([l, d], i) => {
    if (i === 0) return;
    light += `.c .p${String(i)}{color:${safe(l)}}`;
    dark += `.c .p${String(i)}{color:${safe(d)}}`;
  });
  $('palette').textContent = `${light}@media (prefers-color-scheme: dark){${dark}}`;
}

function marksOf(side: [number, number, number][]): Map<number, [number, number][]> {
  const m = new Map<number, [number, number][]>();
  for (const [line, s, e] of side) {
    const list = m.get(line) ?? [];
    list.push([s, e]);
    m.set(line, list);
  }
  return m;
}

function sideHtml(side: 'o' | 'n', line: number, kind: string, withNum = true): string {
  if (line < 0) return `<span class="num"></span><span class="c fill"></span>`;
  const num = withNum ? `<span class="num">${String(line + 1)}</span>` : '';
  const d = diff;
  const text = (side === 'o' ? d?.old : d?.new)?.[line] ?? '';
  const colors = side === 'o' ? d?.colors?.old[line] : d?.colors?.new[line];
  const marks = (side === 'o' ? marksOld : marksNew).get(line) ?? [];
  const full = fullLines.has(`${side}:${String(line)}`);
  return `${num}<span class="c ${kind}" data-side="${side}" data-line="${String(line)}"><span class="t">${lineHtml(text, colors, marks, full)}</span></span>`;
}

function foldHtml(r: ViewRow): string {
  const reg = regs[r.fold ?? -1];
  const n = reg ? hiddenCount(reg) : 0;
  return (
    `<span class="fold-bar"><button type="button" data-act="top" title="Show 20 more lines">↓ 20</button>` +
    `<button type="button" data-act="all" title="Show all hidden lines">⋯ ${String(n)} hidden lines</button>` +
    `<button type="button" data-act="bottom" title="Show 20 more lines">↑ 20</button></span>`
  );
}

function rowHtml(i: number): string {
  const r = rows[i];
  if (!r) return '';
  const cls = `r${r.start ? ' start' : ''}${i === starts[changeAt] ? ' current' : ''}${r.k === 'fold' ? ' fold' : ''}`;
  let inner: string;
  if (r.k === 'fold') inner = foldHtml(r);
  else if (split) inner = sideHtml('o', r.o, r.k === ' ' ? '' : 'del') + sideHtml('n', r.n, r.k === ' ' ? '' : 'add');
  else {
    const kind = r.k === '-' ? 'del' : r.k === '+' ? 'add' : '';
    const line = r.k === '+' ? r.n : r.o;
    const side = r.k === '+' ? 'n' : 'o';
    const nums = `<span class="num">${r.o < 0 ? '' : String(r.o + 1)}</span><span class="num">${r.n < 0 ? '' : String(r.n + 1)}</span>`;
    inner = nums + sideHtml(side, line, kind, false);
  }
  return `<div class="${cls}" data-i="${String(i)}" style="top:${String(i * ROW_H)}px">${inner}</div>`;
}

function renderVisible(): void {
  if (!layer) return;
  const [first, last] = visibleRange(scroller.scrollTop, scroller.clientHeight, ROW_H, rows.length);
  for (const [i, e] of shown)
    if (i < first || i >= last) {
      e.remove();
      shown.delete(i);
    }
  let html = '';
  for (let i = first; i < last; i++) if (!shown.has(i)) html += rowHtml(i);
  if (html === '') return;
  layer.insertAdjacentHTML('beforeend', html);
  for (const e of layer.querySelectorAll<HTMLElement>('.r:not([data-on])')) {
    e.dataset['on'] = '';
    shown.set(Number(e.dataset['i']), e);
  }
}

let frame = 0;
function scheduleRender(): void {
  if (frame !== 0) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    renderVisible();
  });
}

let measured = 0;
function charWidth(): number {
  if (measured > 0) return measured;
  const probe = el('span', 'c probe', 'x'.repeat(100));
  document.body.append(probe);
  measured = probe.getBoundingClientRect().width / 100 || 7.2;
  probe.remove();
  return measured;
}

let longest = { old: 0, new: 0 };
function findLongest(): void {
  let o = 0;
  let n = 0;
  for (const r of rows) {
    if (r.k === 'fold') continue;
    if (r.o >= 0) o = Math.max(o, Math.min(diff?.old?.[r.o]?.length ?? 0, 10_000));
    if (r.n >= 0) n = Math.max(n, Math.min(diff?.new?.[r.n]?.length ?? 0, 10_000));
  }
  longest = { old: o, new: n };
}

function updateHorizontal(): void {
  const range = scrollRange(split, scroller.clientWidth, splitRatio, charWidth(), longest.old, longest.new);
  const bar = $('hbar');
  bar.classList.toggle('hidden', range <= 0);
  $('hbar-inner').style.width = `${String(bar.clientWidth + range)}px`;
  if (range <= 0) scroller.style.setProperty('--sx', '0px');
}

function rebuild(): void {
  if (!diff?.changes) return;
  split = layoutNow() === 'split';
  $('layout-split').classList.toggle('on', split);
  $('layout-inline').classList.toggle('on', !split);
  rows = viewRows(diff.changes, regs, diff.old?.length ?? 0, split);
  starts = rows.flatMap((r, i) => (r.start ? [i] : []));
  for (const e of shown.values()) e.remove();
  shown.clear();
  if (!layer || !scroller.contains(layer)) {
    scroller.replaceChildren();
    layer = el('div', 'layer');
    scroller.append(layer);
  }
  layer.className = `layer ${split ? 'split' : 'inline'}`;
  layer.style.height = `${String(rows.length * ROW_H)}px`;
  applySplit();
  renderVisible();
  findLongest();
  updateHorizontal();
}

function message(text: string): void {
  layer = null;
  for (const e of shown.values()) e.remove();
  shown.clear();
  rows = [];
  starts = [];
  changeAt = -1;
  regs = [];
  scroller.replaceChildren(el('p', 'note', text));
  $('hbar').classList.add('hidden');
  longest = { old: 0, new: 0 };
  applySplit();
}

async function getJson<T extends { error?: string }>(url: string, signal?: AbortSignal): Promise<T> {
  try {
    const r = await fetch(url, signal ? { signal } : {});
    return (await r.json()) as T;
  } catch {
    return { error: 'Thoth did not answer. Press ⟳ to try again.' } as T;
  }
}

function markSelected(p: string): void {
  const lis = [...$('files').querySelectorAll<HTMLElement>('.file')];
  const stops = tabStops(
    lis.map((li) => li.dataset['path'] ?? ''),
    p,
  );
  for (const [i, li] of lis.entries()) {
    li.classList.toggle('sel', li.dataset['path'] === p);
    li.setAttribute('aria-selected', String(li.dataset['path'] === p));
    li.tabIndex = stops[i] ?? -1;
  }
}

async function openFile(p: string): Promise<void> {
  current = p;
  markSelected(p);
  const f = files.find((x) => x.path === p);
  $('diff-path').textContent = f?.oldPath === undefined ? p : `${f.oldPath} → ${p}`;
  $('diff-note').textContent = '';
  message('Loading…');
  const v = await getJson<FileDiff>(`/api/changes?win=${encodeURIComponent(win)}&path=${encodeURIComponent(p)}`);
  if (current !== p) return;
  diff = null;
  if (v.error !== undefined) message(v.error);
  else if (v.hidden === true) message('The content is not shown: the file looks like a key or a secret.');
  else if (v.binary === true) message('Binary file.');
  else if (v.tooLarge === true) message('The file is larger than 1 MB.');
  else if ((v.old?.length ?? 0) + (v.new?.length ?? 0) === 0) message('Empty file.');
  else {
    diff = v;
    paletteCss(v.colors?.palette ?? []);
    marksOld = marksOf((v.changes ?? []).flatMap((c) => c.marks.o));
    marksNew = marksOf((v.changes ?? []).flatMap((c) => c.marks.n));
    fullLines.clear();
    regs = regions(v.changes ?? [], v.old?.length ?? 0, v.new?.length ?? 0);
    changeAt = -1;
    scroller.scrollTop = 0;
    rebuild();
    void loadColors(p, v);
    $('diff-note').textContent = [
      v.hitTimeout === true ? 'The diff took longer than 5 s and stopped early, as in VS Code.' : '',
      v.noNewlineAtEnd === undefined ? '' : `No newline at end of the ${v.noNewlineAtEnd} file.`,
    ]
      .filter((t) => t !== '')
      .join(' ');
  }
}

async function loadColors(p: string, v: FileDiff): Promise<void> {
  const c = await getJson<{ error?: string; colors?: FileDiff['colors'] | null }>(
    `/api/changes?win=${encodeURIComponent(win)}&path=${encodeURIComponent(p)}&colors=1`,
  );
  if (diff !== v || !c.colors) return;
  v.colors = c.colors;
  paletteCss(c.colors.palette);
  for (const e of shown.values()) e.remove();
  shown.clear();
  renderVisible();
}

function counts(f: ChangedFile): HTMLElement {
  const s = el('span', 'counts');
  if (f.added !== null || f.removed !== null) {
    if ((f.added ?? 0) > 0) s.append(el('span', 'plus', `+${String(f.added)}`));
    if ((f.removed ?? 0) > 0) s.append(el('span', 'minus', `−${String(f.removed)}`));
  }
  return s;
}

function renderList(l: ChangeList): void {
  const ul = $('files');
  ul.replaceChildren();
  files = l.files ?? [];
  let plus = 0;
  let minus = 0;
  for (const f of files) {
    plus += f.added ?? 0;
    minus += f.removed ?? 0;
    const li = el('li', `file st-${f.status}`);
    li.dataset['path'] = f.path;
    li.title = f.path;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    const slash = f.path.lastIndexOf('/');
    li.append(
      statusLetter(f.status),
      el('span', 'name', f.path.slice(slash + 1)),
      el('span', 'dir', slash < 0 ? '' : f.path.slice(0, slash)),
      counts(f),
    );
    li.addEventListener('click', () => void openFile(f.path));
    ul.append(li);
  }
  markSelected(current);
  const where =
    l.base === undefined
      ? ''
      : l.base.ref === ''
        ? 'not committed yet'
        : `since ${l.base.ref} ${l.base.sha.slice(0, 7)}`;
  $('summary').textContent = `${l.branch ?? ''} · ${where} · ${listSummary(files.length, l.total)}`;
  $('total').replaceChildren(el('span', 'plus', `+${String(plus)}`), el('span', 'minus', `−${String(minus)}`));
}

async function load(keepView = false, signal?: AbortSignal): Promise<void> {
  if (!win) {
    message('No session.');
    return;
  }
  const l = await getJson<ChangeList>(`/api/changes?win=${encodeURIComponent(win)}`, signal);
  if (signal?.aborted === true) return;
  if (l.error !== undefined || !l.git) {
    $('files').replaceChildren();
    $('summary').textContent = l.error ?? l.why ?? 'This folder is not a git repository.';
    message('No changes to show.');
    return;
  }
  const before = fileKey(files.find((f) => f.path === current));
  renderList(l);
  const now = files.find((f) => f.path === current);
  if (keepView && now !== undefined && fileKey(now) === before) {
    markSelected(current);
    return;
  }
  const keep = now ? current : (files[0]?.path ?? '');
  if (keep) await openFile(keep);
  else message('No changes.');
}

function step(dir: 1 | -1): void {
  const at = starts[changeAt];
  const top = scroller.scrollTop;
  const inView = at !== undefined && at * ROW_H >= top && at * ROW_H < top + scroller.clientHeight;
  if (!inView && starts.length > 0) {
    const topRow = top / ROW_H;
    const bottomRow = (top + scroller.clientHeight) / ROW_H;
    changeAt = dir === 1 ? starts.filter((r) => r < topRow).length - 1 : starts.filter((r) => r < bottomRow).length;
  }
  const next = changeAt + dir;
  if (next >= 0 && next < starts.length) {
    changeAt = next;
    const row = starts[next] ?? 0;
    scroller.scrollTop = Math.max(0, row * ROW_H - scroller.clientHeight / 2);
    for (const e of shown.values()) e.classList.toggle('current', Number(e.dataset['i']) === row);
    scheduleRender();
    return;
  }
  const f = files[files.findIndex((x) => x.path === current) + dir];
  if (f)
    void openFile(f.path).then(() => {
      if (dir === -1) changeAt = starts.length;
      step(dir);
    });
}

function setLayout(v: Layout): void {
  chosenLayout = v;
  saveLayout(v);
  rebuild();
}

scroller.addEventListener('scroll', scheduleRender, { passive: true });
function wheelSideways(e: WheelEvent): boolean {
  const dx = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
  if (Math.abs(dx) <= Math.abs(e.shiftKey ? 0 : e.deltaY)) return false;
  $('hbar').scrollLeft += dx;
  e.preventDefault();
  return true;
}
scroller.addEventListener('wheel', wheelSideways, { passive: false });
$('split-sash').addEventListener(
  'wheel',
  (e) => {
    if (wheelSideways(e)) return;
    scroller.scrollTop += e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * ROW_H : e.deltaY;
    e.preventDefault();
  },
  { passive: false },
);
$('hbar').addEventListener('scroll', () => {
  scroller.style.setProperty('--sx', `${String($('hbar').scrollLeft)}px`);
});
scroller.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!b) return;
  const act = b.dataset['act'];
  const row = rows[Number(b.closest<HTMLElement>('.r')?.dataset['i'])];
  if (act === 'more') {
    const c = b.closest<HTMLElement>('.c');
    if (c) fullLines.add(`${c.dataset['side'] ?? ''}:${c.dataset['line'] ?? ''}`);
  } else if (row?.fold !== undefined && (act === 'top' || act === 'bottom' || act === 'all')) {
    const r = regs[row.fold];
    if (r) regs[row.fold] = reveal(r, act);
  }
  rebuild();
});

function sash(
  id: string,
  o: { start: () => number; move: (v: number) => void; save: () => void; reset: () => void },
): void {
  const line = $(id);
  let from: { x: number; size: number; pointer: number } | null = null;
  let moved = false;
  line.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    line.setPointerCapture(e.pointerId);
    from = { x: e.clientX, size: o.start(), pointer: e.pointerId };
    moved = false;
    line.classList.add('drag');
    document.body.classList.add('resizing');
  });
  line.addEventListener('pointermove', (e) => {
    if (from?.pointer !== e.pointerId) return;
    if (!moved && e.clientX === from.x) return;
    moved = true;
    o.move(from.size + e.clientX - from.x);
  });
  const end = (e: PointerEvent): void => {
    if (from?.pointer !== e.pointerId) return;
    from = null;
    line.classList.remove('drag');
    document.body.classList.remove('resizing');
    if (moved) o.save();
  };
  line.addEventListener('pointerup', end);
  line.addEventListener('pointercancel', end);
  line.addEventListener('lostpointercapture', end);
  line.addEventListener('dblclick', () => {
    o.reset();
  });
}
sash('files-sash', {
  start: () => $('files').getBoundingClientRect().width,
  move: (v) => {
    filesWant = filesWidth(v, pageMain.clientWidth);
    applyFiles();
  },
  save: () => {
    saveSize(FILES_KEY, filesWant);
  },
  reset: () => {
    filesWant = null;
    saveSize(FILES_KEY, null);
    applyFiles();
  },
});
sash('split-sash', {
  start: () => splitWidths(splitRatio, scroller.clientWidth).at,
  move: (v) => {
    splitRatio = ratioAt(v, scroller.clientWidth);
    applySplit();
    updateHorizontal();
  },
  save: () => {
    saveSize(SPLIT_KEY, splitRatio);
  },
  reset: () => {
    splitRatio = null;
    saveSize(SPLIT_KEY, null);
    applySplit();
    updateHorizontal();
  },
});
applyFiles();
new ResizeObserver(applyFiles).observe(pageMain);

$('layout-split').addEventListener('click', () => {
  setLayout('split');
});
$('layout-inline').addEventListener('click', () => {
  setLayout('inline');
});
$('next').addEventListener('click', () => {
  step(1);
});
$('prev').addEventListener('click', () => {
  step(-1);
});
const refresher = new Refresher((busy) => {
  const b = $('refresh');
  b.classList.toggle('busy', busy);
  if (busy) b.setAttribute('aria-busy', 'true');
  else b.removeAttribute('aria-busy');
});
$('refresh').addEventListener('click', () => {
  void refresher.run((signal) => load(false, signal));
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'F7') {
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
    return;
  }
  const li = document.activeElement;
  if (!(li instanceof HTMLElement) || !li.classList.contains('file')) return;
  const to = e.key === 'ArrowDown' ? li.nextElementSibling : e.key === 'ArrowUp' ? li.previousElementSibling : null;
  if (to instanceof HTMLElement) {
    e.preventDefault();
    to.focus();
    to.click();
  } else if (e.key === 'Enter') li.click();
});
let lastSplit = layoutNow() === 'split';
new ResizeObserver(() => {
  const s = layoutNow() === 'split';
  if (s !== lastSplit && diff) rebuild();
  else {
    applySplit();
    scheduleRender();
    updateHorizontal();
  }
  lastSplit = s;
}).observe(scroller);
window.reloadChanges = () => {
  void load(true);
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void load(true);
});
void load();
