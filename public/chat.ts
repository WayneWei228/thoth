import {
  DONE_SHOW_MS,
  MIN_ACTIVE_MS,
  asQuote,
  liveThinkingSeconds,
  roughDuration,
  thinkingLabel,
  thoughtFor,
} from './thinking.js';
import { sentFileToast } from './helpers.js';
import { pendingLive, pendingNote, queuedNote } from './pending.js';
import { ChatStatus } from './chat_status.js';
import type { PollResult } from './chat_status.js';
import { joinPages, withEarlierPage } from './chat_pages.js';
import { countLabel, findMatches, nextIndex } from './chat_find.js';
import { preview } from './tool_output.js';
import { toolName, toolStatus } from './tool_status.js';
import { spokenWorking } from './working_text.js';
import { focusBackTo, trapNext } from './modal_focus.js';
import { stepGroups } from './step_groups.js';
import type { Groups } from './step_groups.js';
import { perfEvent, startPerf, timed, timedFetch } from './perf.js';
import { limiter } from './limit.js';

interface ImageRef {
  src?: string;
  path?: string;
}
interface FileRef {
  path: string;
  name: string;
  ext: string;
}
interface TextBlock {
  type: 'text';
  text: string;
}
interface ThinkingBlock {
  type: 'thinking';
  text: string;
  key: string;
}
interface ToolBlock {
  type: 'tool';
  id?: string;
  name: string;
  summary: string;
  status: string;
  result?: string;
  resultLines?: number;
  images?: ImageRef[];
  sent?: { caption?: string; images: { path: string }[]; files?: FileRef[] };
}
type Block = TextBlock | ThinkingBlock | ToolBlock;
interface UserItem {
  id: string;
  role: 'user';
  ts?: string | number;
  text: string;
  images?: ImageRef[];
  files?: FileRef[];
  summary?: true;
}
interface AssistantItem {
  id: string;
  role: 'assistant';
  ts?: string | number;
  blocks: Block[];
  turnSeconds?: number;
  endsTurn?: boolean;
}
type Item = UserItem | AssistantItem;
interface Pending {
  at: number;
  text: string;
  phase?: string;
  id?: string;
}
interface ChatAnswer {
  unchanged?: boolean;
  mtime: number;
  items?: Item[];
  pending?: Pending[];
  queued?: Queued[];
  more?: boolean;
}
interface Queued {
  id: string;
  text: string;
  files: string[];
  at: number;
  typing: boolean;
}
interface EarlierAnswer {
  items: Item[];
  more: boolean;
}
interface StateAnswer {
  sessions?: { id: string; state: string; live?: string }[];
}

function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing`);
  return el;
}

const params = new URLSearchParams(location.search);
const win = params.get('win') ?? '';
startPerf('chat');
let firstShown = false;
let queuedKey = '';
if (params.get('look') === 'website') document.documentElement.classList.add('website');
const log = byId('log');
const jump = byId('jump');
const working = byId('working');
const lightbox = byId('lightbox');
const conn = byId('conn');
const earlierBar = byId('earlier-bar');
const earlierBtn = byId('earlier') as HTMLButtonElement;
const status = new ChatStatus(win);

marked.use(markedKatex({ throwOnError: false, nonStandard: true }));
marked.use({ gfm: true, breaks: false });

const dark =
  !document.documentElement.classList.contains('website') && matchMedia('(prefers-color-scheme: dark)').matches;
let mermaidReady: Promise<typeof mermaid> | null = null;
function loadMermaid(): Promise<typeof mermaid> {
  mermaidReady ??= new Promise<typeof mermaid>((resolve, reject) => {
    const t0 = performance.now();
    const s = document.createElement('script');
    s.src = '/vendor/mermaid.js';
    s.addEventListener('load', () => {
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default' });
      perfEvent({ kind: 'open', ms: performance.now() - t0, name: 'mermaid loaded' });
      resolve(mermaid);
    });
    s.addEventListener('error', () => {
      mermaidReady = null;
      reject(new Error('mermaid did not load'));
    });
    document.head.append(s);
  });
  return mermaidReady;
}
let diagramSeq = 0;
async function renderDiagram(holder: HTMLElement, source: string): Promise<void> {
  try {
    const t0 = performance.now();
    const m = await loadMermaid();
    const { svg } = await m.render(`mmd-${String(++diagramSeq)}`, source);
    holder.innerHTML = svg;
    holder.classList.add('diagram-ok');
    perfEvent({ kind: 'render', ms: performance.now() - t0, name: 'diagram' });
  } catch {
    holder.classList.add('diagram-failed');
    holder.textContent = 'Could not draw this diagram.';
    holder.parentElement?.querySelector('details')?.setAttribute('open', '');
  }
}

function toNative(msg: Record<string, string>): boolean {
  const h = window.webkit?.messageHandlers?.panel;
  if (h) {
    h.postMessage(msg);
    return true;
  }
  return false;
}
function announce(text: string): void {
  const box = byId('announce');
  box.textContent = '';
  setTimeout(() => {
    box.textContent = text;
  }, 50);
}
function copyText(text: string): void {
  const clip = navigator.clipboard as Clipboard | undefined;
  if (!toNative({ type: 'copy', text }) && clip) void clip.writeText(text);
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(s: unknown): string {
  return String(s).replaceAll(/[&<>"']/g, (c) => ESC[c] ?? c);
}

function renderMarkdown(text: string): HTMLDivElement {
  const src = text
    .replaceAll(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `$$${m}$$`)
    .replaceAll(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m}$`);
  const html = DOMPurify.sanitize(marked.parse(src, { async: false }), {
    ADD_ATTR: ['target', 'encoding'],
    ADD_TAGS: ['semantics', 'annotation'],
  });
  const box = document.createElement('div');
  box.className = 'md';
  box.innerHTML = html;
  for (const pre of box.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    const lang = (code ? /language-([\w+-]+)/.exec(code.className) : null)?.[1] ?? '';
    if (lang === 'mermaid' && code) {
      const fig = document.createElement('figure');
      fig.className = 'diagram';
      fig.setAttribute('role', 'img');
      fig.setAttribute('aria-label', 'Mermaid diagram');
      const holder = document.createElement('div');
      const source = document.createElement('details');
      source.innerHTML = '<summary>Diagram source</summary>';
      const srcPre = document.createElement('pre');
      srcPre.textContent = code.textContent;
      source.append(srcPre);
      fig.append(holder, source);
      pre.replaceWith(fig);
      void renderDiagram(holder, code.textContent);
      continue;
    }
    if (code) void shiki(pre, code.textContent, lang);
    const wrap = document.createElement('div');
    wrap.className = 'code';
    wrap.innerHTML = `<div class="code-head"><span>${esc(lang || 'code')}</span><button type="button" aria-label="Copy code">Copy</button></div>`;
    pre.replaceWith(wrap);
    wrap.append(pre);
    const button = wrap.querySelector('button');
    if (button)
      button.addEventListener('click', () => {
        copyText(code ? code.textContent : pre.textContent);
        button.textContent = 'Copied';
        announce('Copied');
        setTimeout(() => {
          button.textContent = 'Copy';
        }, 1200);
      });
  }
  for (const t of box.querySelectorAll('table')) {
    const w = document.createElement('div');
    w.className = 'table-wrap';
    t.replaceWith(w);
    w.append(t);
  }
  for (const a of box.querySelectorAll('a')) if (a.getAttribute('href')?.startsWith('#') !== true) a.target = '_blank';
  for (const k of box.querySelectorAll('.katex')) {
    const tex = k.querySelector('annotation');
    k.setAttribute('role', 'img');
    k.setAttribute('aria-label', `Formula: ${tex ? tex.textContent.trim() : k.textContent}`);
  }
  return box;
}

const highlightSlot = limiter(2, { newestFirst: true });
async function shiki(pre: HTMLPreElement, text: string, lang: string): Promise<void> {
  try {
    const r = await highlightSlot(async () =>
      pre.isConnected
        ? fetch('/api/highlight', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: text, lang }),
            signal: AbortSignal.timeout(10_000),
          })
        : null,
    );
    if (r === null || !r.ok) return;
    const { html } = (await r.json()) as { html: string };
    const tmp = document.createElement('div');
    tmp.innerHTML = DOMPurify.sanitize(html);
    const out = tmp.firstElementChild;
    if (out && pre.isConnected) {
      out.setAttribute('aria-label', `Code (${lang || 'text'}), highlighted`);
      pre.replaceWith(out);
    }
  } catch {}
}

function imgEl(im: ImageRef): HTMLButtonElement {
  const src = im.src ?? `/api/attachment?path=${encodeURIComponent(im.path ?? '')}`;
  const name = im.path === undefined ? 'image' : (im.path.split('/').pop() ?? '');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'thumb';
  btn.setAttribute('aria-label', `Open image ${name}`);
  const el = document.createElement('img');
  el.src = src;
  el.alt = name;
  el.addEventListener('error', () => {
    btn.remove();
  });
  btn.append(el);
  btn.addEventListener('click', () => {
    openPreview(src, name);
  });
  return btn;
}

let previewSrc = '',
  previewName = '',
  previewOpener: HTMLElement | null = null,
  previewKey: { msg: string; index: number } | null = null;
function openPreview(src: string, name: string): void {
  previewSrc = src;
  previewName = name;
  previewOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const msg = previewOpener?.closest<HTMLElement>('.msg');
  previewKey =
    msg && previewOpener
      ? { msg: msg.dataset['id'] ?? '', index: [...msg.querySelectorAll('.thumb')].indexOf(previewOpener) }
      : null;
  const img = lightbox.querySelector('img');
  if (img) {
    img.src = src;
    img.alt = name;
  }
  lightbox.classList.remove('hidden');
  behindPreview(true);
  byId('lb-close').focus();
}
function closePreview(): void {
  if (lightbox.classList.contains('hidden')) return;
  lightbox.classList.add('hidden');
  behindPreview(false);
  const key = previewKey;
  focusBackTo(previewOpener, () =>
    key
      ? (log.querySelector(`.msg[data-id="${CSS.escape(key.msg)}"]`)?.querySelectorAll<HTMLElement>('.thumb')[
          key.index
        ] ?? null)
      : null,
  )?.focus();
  previewOpener = null;
  previewKey = null;
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || lightbox.classList.contains('hidden')) return;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement.id : '';
  const to = trapNext(['lb-download', 'lb-close'], active, e.shiftKey);
  if (to !== null) {
    e.preventDefault();
    byId(to).focus();
  }
});
const madeInert: HTMLElement[] = [];
function behindPreview(inert: boolean): void {
  if (inert) {
    for (const el of document.body.children)
      if (el !== lightbox && el instanceof HTMLElement && !el.inert) {
        el.inert = true;
        madeInert.push(el);
      }
  } else for (const el of madeInert.splice(0)) el.inert = false;
}
lightbox.addEventListener('click', (e) => {
  if (e.target === lightbox) closePreview();
});
byId('lb-close').addEventListener('click', closePreview);
byId('lb-download').addEventListener('click', () => {
  const abs = new URL(previewSrc, location.href).href;
  if (!toNative({ type: 'saveImage', src: abs, name: previewName })) {
    const a = document.createElement('a');
    a.href = abs;
    a.download = previewName;
    a.click();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePreview();
});

const FILE_ICON: Record<string, string> = {
  pdf: '📕',
  csv: '📊',
  tsv: '📊',
  json: '🧾',
  md: '📝',
  txt: '📄',
  log: '📄',
  ipynb: '📓',
};
function fileGroup(files: FileRef[], { sent = false }: { sent?: boolean } = {}): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'files';
  for (const f of files) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'file';
    const shown = f.name.replace(/^\d{10,}-/, '');
    b.setAttribute('aria-label', `Open file ${shown}`);
    b.innerHTML = `<span class="ficon">${FILE_ICON[f.ext] ?? '📄'}</span><span class="fname">${esc(shown)}</span><span class="fext">${esc(f.ext.toUpperCase())}</span>`;
    if (f.ext === 'pdf') {
      b.classList.add('with-preview');
      const img = document.createElement('img');
      img.className = 'fpreview';
      img.alt = `Preview of ${shown}`;
      const px = String(Math.round(220 * (window.devicePixelRatio || 2)));
      img.src = sent
        ? `/api/file?win=${encodeURIComponent(win)}&path=${encodeURIComponent(f.path)}&thumb=${px}`
        : `/api/thumb?path=${encodeURIComponent(f.path)}&size=${px}`;
      img.addEventListener('error', () => {
        img.remove();
        b.classList.remove('with-preview');
      });
      img.addEventListener('load', () => {
        b.setAttribute('aria-label', `Open file ${shown}, with preview`);
      });
      b.prepend(img);
    }
    b.addEventListener('click', () => {
      if (!sent) {
        if (!toNative({ type: 'openFile', path: f.path }))
          window.open(`/api/attachment?path=${encodeURIComponent(f.path)}`, '_blank', 'noopener');
        return;
      }
      const onHelper = sentFileToast(win);
      if (onHelper !== null) {
        if (!toNative({ type: 'openSent', win, path: f.path }))
          window.parent.postMessage({ type: 'toast', text: onHelper }, location.origin);
        return;
      }
      const q = `win=${encodeURIComponent(win)}&path=${encodeURIComponent(f.path)}`;
      if (!toNative({ type: 'openSent', win, path: f.path })) window.open(`/api/file?${q}`, '_blank');
    });
    box.append(b);
  }
  return box;
}

function imageGroup(images: ImageRef[]): HTMLDivElement {
  const box = document.createElement('div');
  box.className = images.length === 1 ? 'imgs single' : 'imgs grid';
  for (const im of images) box.append(imgEl(im));
  return box;
}

function stepOpen(key: string): boolean {
  try {
    const v = localStorage.getItem(`think:${key}`);
    return v === null ? true : v === '1';
  } catch {
    return true;
  }
}
function rememberStep(key: string, open: boolean): void {
  try {
    localStorage.setItem(`think:${key}`, open ? '1' : '0');
  } catch {}
}
const SPARK =
  '<svg class="step-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5l1.4 3.6 3.6 1.4-3.6 1.4L8 11.5 6.6 7.9 3 6.5l3.6-1.4z" fill="currentColor"/></svg>';
const CHEVRON =
  '<svg class="step-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function thinkingStep(b: ThinkingBlock): HTMLDivElement {
  const step = document.createElement('div');
  step.className = 'step thinking';
  const open = stepOpen(b.key);
  step.classList.toggle('open', open);
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'step-head';
  head.setAttribute('aria-expanded', String(open));
  head.setAttribute('aria-label', 'Thought process');
  head.innerHTML = `${SPARK}<span class="step-label">Thought process</span>${CHEVRON}`;
  const acts = document.createElement('div');
  acts.className = 'step-actions';
  acts.setAttribute('aria-label', 'Thinking actions');
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'act';
  copy.textContent = 'Copy as quote';
  copy.setAttribute('aria-label', 'Copy as quote');
  copy.addEventListener('click', () => {
    copyText(asQuote(b.text));
    copy.textContent = 'Copied';
    announce('Copied');
    setTimeout(() => {
      copy.textContent = 'Copy as quote';
    }, 1200);
  });
  acts.append(copy);
  const body = renderMarkdown(b.text);
  body.classList.add('step-body');
  head.addEventListener('click', () => {
    const now = !step.classList.contains('open');
    step.classList.toggle('open', now);
    head.setAttribute('aria-expanded', String(now));
    rememberStep(b.key, now);
  });
  const row = document.createElement('div');
  row.className = 'step-row';
  row.append(head, acts);
  step.append(row, body);
  return step;
}

function fmtTime(ts: string | number | undefined): string {
  if (ts === undefined || ts === '' || ts === 0) return '';
  const d = new Date(ts);
  const today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString(
    [],
    today
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
  );
}

function actions(it: Item): HTMLDivElement {
  const bar = document.createElement('div');
  bar.className = 'actions';
  const text =
    it.role === 'user'
      ? it.text
      : it.blocks
          .filter((b): b is TextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('\n\n');
  bar.innerHTML = `<span class="time">${esc(fmtTime(it.ts))}</span>`;
  if (it.role === 'assistant' && it.turnSeconds !== undefined && it.turnSeconds !== 0) {
    const w = document.createElement('span');
    w.className = 'worked';
    w.textContent = `Worked for ${roughDuration(it.turnSeconds)}`;
    bar.prepend(w);
  }
  if (text.trim()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'act';
    b.setAttribute('aria-label', 'Copy message');
    b.title = 'Copy message';
    b.textContent = 'Copy';
    b.addEventListener('click', () => {
      copyText(text);
      b.textContent = 'Copied';
      announce('Copied');
      setTimeout(() => {
        b.textContent = 'Copy';
      }, 1200);
    });
    bar.append(b);
  }
  return bar;
}

function summaryNote(text: string): HTMLDetailsElement {
  const d = document.createElement('details');
  d.className = 'summary-note';
  const head = document.createElement('summary');
  head.textContent = 'Conversation summarized';
  const body = document.createElement('div');
  body.className = 'summary-body';
  body.textContent = text;
  d.append(head, body);
  return d;
}

const fullOutput = new Map<string, string>();
function toolOutput(b: ToolBlock, result: string): HTMLElement[] {
  const pre = document.createElement('pre');
  const opened = b.id === undefined ? undefined : fullOutput.get(b.id);
  const p = preview(result, b.resultLines);
  if (opened !== undefined || p.more === '') {
    pre.textContent = opened ?? result;
    return [pre];
  }
  pre.textContent = p.text;
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'show-all';
  more.textContent = p.more;
  more.addEventListener('click', () => {
    void (async () => {
      let whole = result;
      if (b.resultLines !== undefined && b.id !== undefined) {
        more.disabled = true;
        more.textContent = 'Loading…';
        try {
          const r = await fetch(`/api/toolResult?win=${encodeURIComponent(win)}&id=${encodeURIComponent(b.id)}`);
          if (!r.ok) throw new Error(String(r.status));
          whole = ((await r.json()) as { result: string }).result;
        } catch {
          more.disabled = false;
          more.textContent = `Could not load — ${p.more}`;
          return;
        }
      }
      if (b.id !== undefined) fullOutput.set(b.id, whole);
      pre.textContent = whole;
      more.remove();
    })();
  });
  return [pre, more];
}

let groups: Groups = { blocks: new Map(), groups: new Map() };
const openGroups = new Set<string>();
function stepsLine(key: string): HTMLButtonElement {
  const g = groups.groups.get(key);
  const st = toolStatus(g?.status ?? 'done');
  const open = openGroups.has(key);
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'steps';
  b.dataset['group'] = key;
  b.setAttribute('aria-expanded', String(open));
  b.innerHTML = `${CHEVRON}<span class="steps-label">${esc(g?.label ?? '')}</span><span class="st ${st.cls}" role="img" aria-label="${esc(st.label)}">${st.icon}</span>`;
  b.addEventListener('click', () => {
    setGroupOpen(key, !openGroups.has(key));
  });
  return b;
}
function setGroupOpen(key: string, open: boolean): void {
  if (open) openGroups.add(key);
  else openGroups.delete(key);
  for (const e of log.querySelectorAll<HTMLElement>(`[data-group="${CSS.escape(key)}"]`))
    if (e.classList.contains('steps')) e.setAttribute('aria-expanded', String(open));
    else e.classList.toggle('hidden', !open);
}
function groupKeyOf(it: Item): string {
  if (it.role !== 'assistant') return '';
  return it.blocks
    .map((_, i) => {
      const m = groups.blocks.get(`${it.id}:${String(i)}`);
      return m ? `${m.group}${m.first ? `!${JSON.stringify(groups.groups.get(m.group))}` : ''}` : '';
    })
    .join('|');
}

function renderItem(it: Item): HTMLElement {
  const el = document.createElement('section');
  el.className = `msg ${it.role}`;
  el.dataset['id'] = it.id;
  if (it.role === 'user' && it.summary === true) {
    el.classList.add('summary');
    el.append(summaryNote(it.text));
    return el;
  }
  if (it.role === 'user') {
    const images = it.images ?? [],
      files = it.files ?? [];
    if (images.length > 0) el.append(imageGroup(images));
    if (files.length > 0) el.append(fileGroup(files));
    const shown = new Set<string | undefined>([...images.map((i) => i.path), ...files.map((f) => f.path)]);
    const text = it.text
      .split(/(\s+)/)
      .filter((w) => !shown.has(w))
      .join('')
      .trim();
    if (text) {
      const b = document.createElement('div');
      b.className = 'bubble';
      b.textContent = text;
      el.append(b);
    }
    el.append(actions(it));
    return el;
  }
  for (const b of it.blocks) {
    if (b.type === 'text') {
      el.append(renderMarkdown(b.text));
      continue;
    }
    if (b.type === 'thinking') {
      el.append(thinkingStep(b));
      continue;
    }
    const d = document.createElement('details');
    d.className = 'tool';
    const member = groups.blocks.get(`${it.id}:${String(it.blocks.indexOf(b))}`);
    if (member) {
      if (member.first) el.append(stepsLine(member.group));
      d.dataset['group'] = member.group;
      d.classList.add('in-steps');
      d.classList.toggle('hidden', !openGroups.has(member.group));
    }
    const st = toolStatus(b.status);
    d.innerHTML = `<summary><span class="st ${st.cls}" role="img" aria-label="${esc(st.label)}">${st.icon}</span><span class="name">${esc(toolName(b.name))}</span><span class="sum">${esc(b.summary)}</span></summary>`;
    if (b.result !== undefined && b.result !== '') d.append(...toolOutput(b, b.result));
    if (b.images && b.images.length > 0) {
      d.append(imageGroup(b.images));
      d.open = true;
    }
    el.append(d);
    if (b.sent && b.status === 'done') {
      if (b.sent.caption !== undefined && b.sent.caption !== '') {
        const c = document.createElement('p');
        c.className = 'sent-caption';
        c.textContent = b.sent.caption;
        el.append(c);
      }
      if (b.sent.images.length > 0) {
        const g = imageGroup(
          b.sent.images.map((im) => ({
            path: im.path,
            src: `/api/sent?win=${encodeURIComponent(win)}&path=${encodeURIComponent(im.path)}`,
          })),
        );
        g.classList.add('sent');
        el.append(g);
      }
      if (b.sent.files && b.sent.files.length > 0) el.append(fileGroup(b.sent.files, { sent: true }));
    }
  }
  if (it.endsTurn === true) el.append(actions(it));
  return el;
}

let mtime = 0;
let thinkingSince: number | null = null,
  thinkingEnded: number | null = null,
  lastThinkingSecs = 0;
const rendered = new Map<string, string>();
function atBottom(): boolean {
  return window.innerHeight + window.scrollY >= document.body.scrollHeight - 40;
}

function showPlaceholder(text: string): void {
  log.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'empty';
  p.textContent = text;
  log.append(p);
  rendered.clear();
  pendingKey = '';
  queuedKey = '';
}

function showStatus(): void {
  conn.textContent = status.banner;
  conn.classList.toggle('hidden', status.banner === '');
  if (status.placeholder !== '') showPlaceholder(status.placeholder);
}

function apply(items: Item[]): void {
  const stick = atBottom() || rendered.size === 0;
  if (items.length === 0) {
    log.innerHTML = '<p class="empty">No messages yet.</p>';
    rendered.clear();
    pendingKey = '';
    queuedKey = '';
    return;
  }
  if (rendered.size === 0) {
    log.innerHTML = '';
    pendingKey = '';
    queuedKey = '';
  }
  groups = stepGroups(items, toolName);
  const ids = new Set(items.map((i) => i.id));
  for (const [id] of rendered)
    if (!ids.has(id)) {
      log.querySelector(`[data-id="${CSS.escape(id)}"]`)?.remove();
      rendered.delete(id);
    }
  let prev: Element | null = null;
  for (const it of items) {
    const key = JSON.stringify(it) + groupKeyOf(it);
    let el = log.querySelector(`[data-id="${CSS.escape(it.id)}"]`);
    if (rendered.get(it.id) !== key) {
      const fresh = renderItem(it);
      if (el) {
        const open = [...el.querySelectorAll('details')].map((d) => d.open);
        for (const [i, d] of [...fresh.querySelectorAll('details')].entries()) if (open[i] === true) d.open = true;
        el.replaceWith(fresh);
      } else if (prev) prev.after(fresh);
      else log.prepend(fresh);
      el = fresh;
      rendered.set(it.id, key);
    }
    prev = el;
  }
  if (stick) window.scrollTo(0, document.body.scrollHeight);
  if (!findBar.classList.contains('hidden')) runFind(false);
}

const findBar = byId('find');
const findInput = byId('find-q') as HTMLInputElement;
const findCount = byId('find-n');
let findRanges: Range[] = [],
  findAt = -1;
const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
function runFind(fromStart: boolean): void {
  const q = findInput.value;
  const ranges: Range[] = [];
  const walk = document.createTreeWalker(log, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const t = n as Text;
    for (const at of findMatches(t.data, q)) {
      const r = document.createRange();
      r.setStart(t, at);
      r.setEnd(t, Math.min(at + q.length, t.length));
      ranges.push(r);
    }
  }
  findRanges = ranges;
  findAt = ranges.length === 0 ? -1 : fromStart ? 0 : Math.min(Math.max(findAt, 0), ranges.length - 1);
  showFind(fromStart);
}
function showFind(scroll: boolean): void {
  findCount.textContent = findInput.value.trim() === '' ? '' : countLabel(findAt, findRanges.length);
  const cur = findRanges[findAt];
  if (highlights && typeof Highlight !== 'undefined') {
    highlights.set('find', new Highlight(...findRanges.filter((r) => r !== cur)));
    highlights.set('find-current', cur ? new Highlight(cur) : new Highlight());
  }
  if (!cur || !scroll) return;
  for (let e = cur.startContainer.parentElement; e && e !== log; e = e.parentElement) {
    if (e instanceof HTMLDetailsElement) e.open = true;
    const g = e.dataset['group'];
    if (g !== undefined && e.classList.contains('hidden')) setGroupOpen(g, true);
    if (e.classList.contains('step') && !e.classList.contains('open')) {
      e.classList.add('open');
      e.querySelector('.step-head')?.setAttribute('aria-expanded', 'true');
    }
  }
  const box = cur.getBoundingClientRect();
  window.scrollTo(0, window.scrollY + box.top - window.innerHeight / 3);
}
function moveFind(dir: 1 | -1): void {
  findAt = nextIndex(findAt, findRanges.length, dir);
  showFind(true);
}
function closeFind(): void {
  findBar.classList.add('hidden');
  findRanges = [];
  findAt = -1;
  highlights?.delete('find');
  highlights?.delete('find-current');
}
window.openFind = () => {
  findBar.classList.remove('hidden');
  findInput.focus();
  findInput.select();
  if (findInput.value) runFind(false);
};
findInput.addEventListener('input', () => {
  runFind(true);
});
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    moveFind(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    closeFind();
  }
});
byId('find-next').addEventListener('click', () => {
  moveFind(1);
});
byId('find-prev').addEventListener('click', () => {
  moveFind(-1);
});
byId('find-close').addEventListener('click', closeFind);
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    window.openFind?.();
  }
});

let pendingKey = '';
let pending: Pending[] = [];
const pendingErrors = new Map<string, string>();
async function pendingAction(action: 'resend' | 'discardEcho', p: Pending): Promise<void> {
  const id = p.id ?? '';
  pendingErrors.delete(id);
  try {
    const r = await fetch(`/api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: win, echo: p.id ?? '' }),
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      pendingErrors.set(id, `Not delivered: ${j.error ?? 'Request failed'}`);
    }
  } catch {
    pendingErrors.set(id, 'Not delivered: the panel server does not answer');
  }
  pendingKey = '';
  void poll();
}
function applyPending(list: Pending[]): void {
  pending = list;
  for (const id of pendingErrors.keys()) if (!list.some((p) => p.id === id)) pendingErrors.delete(id);
  const key = JSON.stringify(list.map((p) => [p.at, p.text, p.phase, pendingErrors.get(p.id ?? '')]));
  if (key === pendingKey) return;
  pendingKey = key;
  const stick = atBottom();
  for (const e of log.querySelectorAll('.msg.pending')) e.remove();
  if (list.length > 0) log.querySelector('.empty')?.remove();
  for (const p of list) {
    const el = document.createElement('section');
    el.className = 'msg user pending';
    const b = document.createElement('div');
    b.className = 'bubble';
    b.textContent = p.text;
    const note = document.createElement('div');
    note.className = 'actions';
    const view = pendingNote(p.phase);
    const label = document.createElement('span');
    label.className = 'time';
    label.textContent = (view.retry ? pendingErrors.get(p.id ?? '') : undefined) ?? view.note;
    note.append(label);
    if (view.retry) {
      el.classList.add('failed');
      for (const [name, action] of [
        ['Retry', 'resend'],
        ['Discard', 'discardEcho'],
      ] as const) {
        const btn = document.createElement('button');
        btn.className = 'act';
        btn.type = 'button';
        btn.textContent = name;
        btn.addEventListener('click', () => {
          btn.disabled = true;
          void pendingAction(action, p);
        });
        note.append(btn);
      }
    }
    el.append(b, note);
    log.insertBefore(el, log.querySelector('.msg.queued'));
  }
  if (stick) window.scrollTo(0, document.body.scrollHeight);
}

const queuedErrors = new Map<string, string>();
async function unqueue(q: Queued, edit: boolean): Promise<void> {
  queuedErrors.delete(q.id);
  try {
    const r = await fetch('/api/unqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: win, qid: q.id }),
    });
    const j = (await r.json().catch(() => ({}))) as { error?: string; text?: string; attachments?: string[] };
    if (!r.ok) queuedErrors.set(q.id, j.error ?? 'Request failed');
    else if (edit)
      toNative({ type: 'editQueued', win, text: j.text ?? '', files: JSON.stringify(j.attachments ?? []) });
  } catch {
    queuedErrors.set(q.id, 'The panel server does not answer');
  }
  queuedKey = '';
  void poll();
}
function applyQueued(list: Queued[]): void {
  for (const id of queuedErrors.keys()) if (!list.some((q) => q.id === id)) queuedErrors.delete(id);
  const key = JSON.stringify(list.map((q) => [q.id, q.typing, queuedErrors.get(q.id)]));
  if (key === queuedKey) return;
  queuedKey = key;
  const stick = atBottom();
  for (const e of log.querySelectorAll('.msg.queued')) e.remove();
  if (list.length > 0) log.querySelector('.empty')?.remove();
  const canEdit = window.webkit?.messageHandlers?.panel !== undefined;
  for (const q of list) {
    const el = document.createElement('section');
    el.className = 'msg user queued';
    const b = document.createElement('div');
    b.className = 'bubble';
    b.textContent = [q.text, ...q.files.map((f) => f.split('/').pop() ?? f)].filter((x) => x !== '').join('\n');
    const note = document.createElement('div');
    note.className = 'actions';
    const label = document.createElement('span');
    label.className = 'time';
    label.textContent = queuedErrors.get(q.id) ?? queuedNote(q.typing);
    note.append(label);
    if (!q.typing) {
      for (const [name, edit] of canEdit
        ? ([
            ['Edit', true],
            ['Cancel', false],
          ] as const)
        : ([['Cancel', false]] as const)) {
        const btn = document.createElement('button');
        btn.className = 'act';
        btn.type = 'button';
        btn.textContent = name;
        btn.setAttribute('aria-label', `${name} the queued message`);
        btn.addEventListener('click', () => {
          btn.disabled = true;
          void unqueue(q, edit);
        });
        note.append(btn);
      }
    }
    el.append(b, note);
    log.append(el);
  }
  if (stick) window.scrollTo(0, document.body.scrollHeight);
}

let older: Item[] = [],
  windowItems: Item[] = [],
  windowMore = false,
  olderMore = false;
function showEarlierButton(): void {
  const more = older.length > 0 ? olderMore : windowMore;
  earlierBar.classList.toggle('hidden', !more || windowItems.length === 0);
}
async function showEarlier(): Promise<void> {
  const first = older[0] ?? windowItems[0];
  if (!first) return;
  const asked = windowItems;
  earlierBtn.disabled = true;
  earlierBtn.textContent = 'Loading earlier messages…';
  try {
    const r = await timedFetch(`/api/chat?win=${encodeURIComponent(win)}&before=${encodeURIComponent(first.id)}`);
    if (!r.ok) throw new Error(String(r.status));
    const page = (await r.json()) as EarlierAnswer;
    older = withEarlierPage(page.items, older, asked, windowItems);
    olderMore = page.more;
    if (page.items.length === 0) windowMore = false;
    const fromBottom = document.documentElement.scrollHeight - window.scrollY;
    apply([...older, ...windowItems]);
    window.scrollTo(0, document.documentElement.scrollHeight - fromBottom);
    earlierBtn.textContent = 'Show earlier messages';
  } catch {
    earlierBtn.textContent = 'Could not load earlier messages — try again';
  }
  earlierBtn.disabled = false;
  showEarlierButton();
}
earlierBtn.addEventListener('click', () => {
  void showEarlier();
});

let polling = false,
  pollAgain = false,
  pollTimer: ReturnType<typeof setTimeout> | undefined;
async function poll(): Promise<void> {
  if (polling) {
    pollAgain = true;
    return;
  }
  polling = true;
  clearTimeout(pollTimer);
  let recorded = false;
  try {
    const r = await timedFetch(`/api/chat?win=${encodeURIComponent(win)}&since=${String(mtime)}`);
    const result: PollResult = r.ok ? 'ok' : r.status === 404 ? 'missing' : r.status === 503 ? 'loading' : 'failed';
    status.record(result);
    recorded = true;
    if (r.ok) {
      const j = (await r.json()) as ChatAnswer;
      if (j.unchanged !== true) {
        mtime = j.mtime;
        const items = j.items ?? [];
        older = joinPages(older, windowItems, items);
        windowItems = items;
        windowMore = j.more === true;
        const all = [...older, ...items];
        timed(
          'render',
          firstShown ? 'chat update' : 'chat first render',
          () => {
            apply(all);
          },
          { n: all.length },
        );
        showEarlierButton();
      }
      if (!firstShown) {
        firstShown = true;
        const items = j.items?.length ?? 0;
        perfEvent({
          kind: 'open',
          ms: performance.now(),
          name: 'chat shown',
          n: items,
          note: win.startsWith('r:') ? 'peer' : 'local',
        });
      }
      applyPending(j.pending ?? []);
      applyQueued(j.queued ?? []);
    } else if (result !== 'loading') {
      mtime = 0;
      older = [];
      windowItems = [];
      showEarlierButton();
    }
    showStatus();
    const st = (await (await timedFetch('/api/state')).json()) as StateAnswer;
    const s = (st.sessions ?? []).find((x) => x.id === win);
    const live = s !== undefined && s.state === 'working' ? (s.live ?? '') : null;
    const busy = live !== null;
    log.classList.toggle('busy', busy);
    let text = busy ? live || 'Claude is working…' : '';
    const secs = busy ? liveThinkingSeconds(live) : null;
    const now = Date.now();
    if (secs !== null && live !== null) {
      thinkingSince ??= now - secs * 1000;
      lastThinkingSecs = secs;
      text = `${thinkingLabel(secs)} ${live.replace(/^.*?…\s*/, '')}`;
    } else if (thinkingSince !== null) {
      thinkingEnded ??= now;
      const activeFor = now - thinkingSince;
      if (now < thinkingEnded + Math.max(0, MIN_ACTIVE_MS - activeFor)) text = thinkingLabel(lastThinkingSecs);
      else if (now < thinkingEnded + Math.max(0, MIN_ACTIVE_MS - activeFor) + DONE_SHOW_MS)
        text = thoughtFor(lastThinkingSecs);
      else {
        thinkingSince = thinkingEnded = null;
      }
    }
    const last = pending.at(-1);
    if (last && pendingLive(last.phase)) text = pendingLive(last.phase);
    working.classList.toggle('hidden', !text);
    if (text) {
      const liveEl = working.querySelector('.live');
      if (liveEl) liveEl.textContent = text;
      const spoken = spokenWorking(last ? pendingLive(last.phase) : '');
      const sr = byId('working-sr');
      if (sr.textContent !== spoken) sr.textContent = spoken;
    }
  } catch {
    if (!recorded) {
      status.record('failed');
      showStatus();
    }
  }
  polling = false;
  pollTimer = setTimeout(
    () => {
      void poll();
    },
    pollAgain ? 0 : pending.length > 0 ? 300 : 1000,
  );
  pollAgain = false;
}
window.pollNow = () => {
  void poll();
};

window.addEventListener('scroll', () => jump.classList.toggle('hidden', atBottom()));
jump.addEventListener('click', () => {
  window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
});
void poll();
