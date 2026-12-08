import { presence, presenceText } from './device_status.js';
import { confirmedFetch, waitText } from './local_auth.js';
import {
  askingNoteHtml,
  autoFixable,
  checkPath,
  firstScreen,
  joinBoxHtml,
  joinKey,
  MOVE_LOCK_MS,
  moveRuns,
  READY_SETTLE_MS,
  readyHtml,
  returnAnswer,
  sameControl,
  startHtml,
  waitingHtml,
} from './setup_screens.js';
import type { Busy, Computer, FirstScreen, Kit, Presence, Problem } from './setup_screens.js';

interface Commands {
  posix: string;
  windows: string;
}
interface Device {
  name: string;
  os: string;
  self?: boolean;
  connected?: boolean;
  sessions?: number;
  lastSeen?: number;
  pairing?: { expires: number } | null;
  revoked?: boolean;
}
interface FixAction {
  id: string;
  label: string;
  note?: string;
}
interface Check {
  id?: string;
  ok: boolean;
  optional?: boolean;
  title: string;
  cause?: string;
  detail?: string;
  fix?: string;
  actions?: FixAction[];
  steps?: string[];
  perm?: boolean;
}
interface CloudDevice {
  id: string;
  name: string;
  os: string;
  host?: string;
  self?: boolean;
  joined?: boolean;
  sessions: number;
  lastSeen?: number;
  error?: string;
  online?: boolean | null;
  lastHeartbeat?: number;
  digits?: string;
}
interface Push {
  ok: boolean;
  sessions?: number;
  message?: string;
}
interface Cloud {
  up: boolean;
  error?: string;
  host?: string;
  pending?: CloudDevice[];
  later?: CloudDevice[];
  approved?: CloudDevice[];
  ignored?: CloudDevice[];
  commands: Commands;
  self?: { device?: string; error?: string; push?: Push | null; pushing?: boolean };
  recovery?: 'show' | 'ssh' | 'set' | 'none' | 'unknown';
  recoveryCommand?: string;
  recoveryId?: string;
}
interface CreateView {
  state: 'none' | 'waiting' | 'joined' | 'refused';
  host?: string;
  command?: string;
  error?: string;
  note?: string;
}
interface Setup {
  left?: { hub: string; at: number; why: 'left' | 'removed' };
  done: boolean;
  step: number;
  devices: Device[];
  brain?: string | null;
  cloud?: Cloud | null;
  asking?: { hub: string; device: string; digits: string; since?: number } | null;
  joinNotice?: string;
  checks: Check[];
  keepOn: { ack: boolean; check: Check };
  local: string;
  migrated?: boolean;
  create?: CreateView;
  confirmBlock?: string;
}
interface Code {
  device: string;
  code: string;
  expires: number;
  commands: Commands;
}
interface Pair {
  code: string;
  expires: number;
  commands: Commands;
  addresses: string[];
}
interface OutsideRow {
  sid: string;
  ok: boolean;
  name: string;
  title?: string;
  shown?: string;
  folder: string;
  kind?: string;
  status?: string;
  agent?: string;
  move?: string;
  moveText?: string;
  problem?: string;
}
interface BrainDevice {
  name: string;
  os: string;
  self?: boolean;
  error?: string;
  known?: boolean;
  connected?: boolean;
  lastSync?: number;
  sessions: number;
}
interface Outside {
  error?: string;
  brain?: { up: boolean; cloud?: boolean; error?: string; fix: string; devices: BrainDevice[] } | null;
  outside: OutsideRow[];
}
interface Move {
  state: 'moving' | 'done' | 'error';
  msg?: string;
  since?: number;
}
interface MapNode {
  name: string;
  os: string;
  on: boolean;
}
interface Hub {
  name: string;
  os: string;
  sub: string;
}

class ApiError extends Error {
  problem: Problem | undefined;
  constructor(message: string, problem: Problem | undefined) {
    super(message);
    this.problem = problem;
  }
}
const errMsg = (x: unknown): string => (x instanceof Error ? x.message : String(x));

const CLOUD = ':cloud';
const OS: Record<string, string> = {
  macos: 'macOS',
  darwin: 'macOS',
  linux: 'Linux',
  windows: 'Windows',
  'windows-wsl': 'Windows (WSL)',
};
const OS_CHOICES = ['macos', 'linux', 'windows'];
const SLEEP_ADVICE: Record<string, string> = {
  macos:
    'On the Mac: System Settings, Energy (or Battery, Options). Turn on "Prevent automatic sleeping when the display is off", and keep it plugged in.',
  linux:
    'On the Linux computer: turn off automatic suspend in Settings, Power. Or run: sudo systemctl mask sleep.target suspend.target',
  windows: 'On the Windows PC: Settings, System, Power. Set "When plugged in, put my device to sleep after" to Never.',
  'windows-wsl':
    'On the Windows PC: Settings, System, Power. Set "When plugged in, put my device to sleep after" to Never.',
};
let state: Setup | null = null;
let O: Outside | null = null;
let ADDING = false,
  CHANGING = false;
let CHOOSING = false,
  SERVER_OPEN = false,
  ACTS = 0,
  LAST_ADDRESS = '',
  READY_PROBLEM = '';
let SHOWN: FirstScreen | '' = '';
let FROZEN = false;
let UNTOUCHED = false,
  READY_AT = 0;
let CHECKS_DRAWN = '',
  OUTSIDE_DRAWN = '';
const CONTROLS = 'button, a[href], summary, select, textarea, input';
let BUSY: Busy | 'cancel' | 'finish' = '';
let JOIN_PROBLEM: Problem | null = null,
  CREATE_PROBLEM: Problem | null = null;
let PICK: string | null = null;
let CODE: Code | null = null,
  CODE_ERR = '';
const PAIRS: Record<string, Pair | undefined> = {},
  PAIR_ERR: Record<string, string | undefined> = {},
  MOVE: Record<string, Move | undefined> = {};
function S(): Setup {
  if (!state) throw new Error('the setup state is not loaded');
  return state;
}
const isCloud = (): boolean => state !== null && state.brain === CLOUD;
const has = (s: string | null | undefined): s is string => s !== undefined && s !== null && s !== '';
const n = (x: number): string => String(x);
const nonZero = (x: number | undefined): x is number => x !== undefined && x !== 0;

function maybe(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#${id}`);
}
function $(id: string): HTMLElement {
  const el = maybe(id);
  if (!el) throw new Error(`#${id} is missing`);
  return el;
}
function typed<T extends HTMLElement>(id: string, type: new () => T): T {
  const el = $(id);
  if (!(el instanceof type)) throw new TypeError(`#${id} has the wrong type`);
  return el;
}
const $input = (id: string): HTMLInputElement => typed(id, HTMLInputElement);
const $button = (id: string): HTMLButtonElement => typed(id, HTMLButtonElement);
const $dialog = (id: string): HTMLDialogElement => typed(id, HTMLDialogElement);
const $details = (id: string): HTMLDetailsElement => typed(id, HTMLDetailsElement);
const $textarea = (id: string): HTMLTextAreaElement => typed(id, HTMLTextAreaElement);
const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const AGENT_PILL: Record<string, string> = {
  codex: 'Codex',
  omp: 'oh-my-pi',
  agy: 'Antigravity',
  opencode: 'OpenCode',
};
const agentPill = (agent: string | undefined): string => {
  const name = AGENT_PILL[agent ?? ''];
  return name === undefined ? '' : ` <span class="pill">${name}</span>`;
};
const esc = (t: string | number | null | undefined): string =>
  String(t ?? '').replaceAll(/[&<>"']/g, (c) => ESC[c] ?? c);

const I = {
  check:
    '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5l8 14H2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M10 8v4M10 14.3v.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  bad: '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10 5.5v5.5M10 13.8v.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  ok: '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M6.5 10.3l2.3 2.3 4.7-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  info: '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10 9v5M10 6.2v.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  chev: '<svg class="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  dotOk:
    '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" style="color:var(--green);flex:none"><circle cx="9" cy="9" r="7" fill="currentColor" opacity=".16"/><path d="M5.5 9.2l2.2 2.2 4.6-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  dotOpt:
    '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" style="color:var(--muted);flex:none"><circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  dotBad:
    '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" style="color:var(--red);flex:none"><circle cx="9" cy="9" r="7" fill="currentColor" opacity=".16"/><path d="M9 5v5M9 12.6v.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
};
const GLYPH: Record<string, string> = {
  macos: '<rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2 19h20"/>',
  darwin: '<rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2 19h20"/>',
  windows: '<rect x="3" y="4" width="18" height="12" rx="1.6"/><path d="M9 20h6M12 16v4"/>',
  'windows-wsl': '<rect x="3" y="4" width="18" height="12" rx="1.6"/><path d="M9 20h6M12 16v4"/>',
  linux: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h3"/>',
  session: '<path d="M4 6l4 4-4 4"/><path d="M11 16h9"/>',
  cloud: '<path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.4 9.2 4.5 4.5 0 0 0 7 18z"/>',
};
const svgGlyph = (kind: string, size: number): string =>
  `<svg width="${n(size)}" height="${n(size)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${GLYPH[kind] ?? GLYPH['linux'] ?? ''}</svg>`;
const glyph = (kind: string): string => svgGlyph(kind, 22);

function waitNote(on: boolean, prompt?: string): void {
  let el = document.querySelector<HTMLElement>('#confirmwait');
  if (!on) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = 'confirmwait';
    el.setAttribute('role', 'status');
    el.className = 'confirmwait';
    document.body.append(el);
  }
  el.textContent = waitText(prompt);
}
function blockGuarded(): void {
  const why = S().confirmBlock ?? '';
  if (!why) return;
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-decide="approve"], #codego, .pair')) {
    b.disabled = true;
    b.title = why;
  }
}
async function api<T = Setup>(path: string, body?: Record<string, unknown>): Promise<T> {
  let r: { status: number; json: unknown };
  try {
    r = await confirmedFetch(
      path,
      body === undefined
        ? { cache: 'no-store' }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      (p) => {
        waitNote(true, p.prompt);
      },
    );
  } catch {
    throw new Error(
      'The panel server on this computer did not answer. Check that it is still running (thoth web), then try again.',
    );
  } finally {
    waitNote(false);
  }
  const j = (r.json ?? {}) as { error?: string; problem?: Problem };
  if (r.status !== 200) throw new ApiError(j.error ?? `The server refused the request (${n(r.status)}).`, j.problem);
  return j as T;
}
async function copy(text: string, btn: HTMLElement | null): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const old = btn.innerHTML;
      btn.textContent = 'Copied';
      setTimeout(() => {
        btn.innerHTML = old;
      }, 1600);
    }
  } catch {
    $textarea('copytext').value = text;
    $dialog('copybox').showModal();
    $textarea('copytext').select();
  }
}
async function copyDiagnostics(btn: HTMLElement): Promise<void> {
  let t: string;
  try {
    const r = await fetch('/api/setupDiagnostics', { cache: 'no-store' });
    t = await r.text();
  } catch {
    t = 'The panel server did not answer, so no diagnostics could be collected.';
  }
  await copy(t, btn);
}
function ago(t: number): string {
  const m = Math.round((Date.now() - t) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${n(m)} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${n(h)} h ago` : `${n(Math.round(h / 24))} days ago`;
}
const plural = (count: number, w: string): string => `${n(count)} ${w}${count === 1 ? '' : 's'}`;
function thisComputer(): Device {
  const me = S().devices.find((d) => d.self === true);
  if (!me) throw new Error('this computer is not in the device list');
  return me;
}
const others = (): Device[] => S().devices.filter((d) => d.self !== true);
function errBox(msg: string, title = 'That did not work'): string {
  return `<div class="note bad" role="alert">${I.bad}<div><p class="t">${esc(title)}</p><p>${esc(msg)}</p>
    <div class="acts"><button class="linkbtn" data-diag>Copy diagnostics</button><span class="small muted">Paste them when you ask for help.</span></div></div></div>`;
}
const CMD = /^(?:brew|sudo|curl|python3|thoth|npm|node|scripts\/|winget)\b/;
function fixBlock(fix: string | undefined): string {
  let text = (fix ?? '').trim(),
    note = '';
  const par = /^(.*?)\s+\(([^()]*)\)$/.exec(text);
  if (par) {
    text = par[1] ?? '';
    note = par[2] ?? '';
  }
  let prose = '',
    cmd = '';
  if (CMD.test(text)) cmd = text;
  else {
    const m = /^(.*?:)\s+(\S.*)$/.exec(text);
    if (m && CMD.test(m[2] ?? '')) {
      prose = m[1] ?? '';
      cmd = m[2] ?? '';
    } else prose = text + (note ? ` (${note})` : '');
  }
  if (!cmd) return `<p class="fixp">${esc(prose)}</p>`;
  return `${prose ? `<p class="fixp">${esc(prose)}</p>` : ''}${cmdBlock(cmd)}${note ? `<p class="fixp small muted">${esc(note.charAt(0).toUpperCase() + note.slice(1))}.</p>` : ''}`;
}
const cmdBlock = (cmd: string): string =>
  `<div class="cmd"><span>${esc(cmd)}</span><button class="btn small" data-copy="${esc(cmd)}">Copy</button></div>`;

function deviceMap(hub: Hub, around: MapNode[]): string {
  const W = 440,
    cx = W / 2,
    cy = 38,
    count = around.length,
    H = count ? 186 : 80;
  const pts = around.map((d, i) => ({ d, x: count === 1 ? cx : 46 + i * ((W - 92) / (count - 1)), y: 128 }));
  const edges = pts
    .map(
      (p) =>
        `<path class="edge ${p.d.on ? 'on' : ''}" d="M${n(cx)} ${n(cy + 26)} C ${n(cx)} ${n(cy + 62)}, ${n(p.x)} ${n(p.y - 52)}, ${n(p.x)} ${n(p.y - 19)}"/>`,
    )
    .join('');
  const nodes = pts
    .map((p) => {
      let anchor = 'middle';
      if (count > 1 && p.x < 70) anchor = 'start';
      else if (count > 1 && p.x > W - 70) anchor = 'end';
      let tx = p.x;
      if (anchor === 'start') tx = p.x - 18;
      else if (anchor === 'end') tx = p.x + 18;
      return `<circle class="node ${p.d.on ? 'on' : ''}" cx="${n(p.x)}" cy="${n(p.y)}" r="18"/>
      <g class="glyph ${p.d.on ? 'on' : ''}" transform="translate(${n(p.x - 10)} ${n(p.y - 10)})">${svgGlyph(p.d.os, 20)}</g>
      <text x="${n(tx)}" y="${n(p.y + 36)}" style="text-anchor:${anchor}">${esc(p.d.name)}</text>`;
    })
    .join('');
  const label = `${hub.name} (${hub.sub})${count ? `: ${around.map((d) => `${d.name} ${d.on ? 'connected' : 'not connected'}`).join(', ')}` : ''}`;
  return `<svg class="map" viewBox="0 0 ${n(W)} ${n(H)}" role="img" aria-label="${esc(label)}">${edges}
    <circle class="hubring" cx="${n(cx)}" cy="${n(cy)}" r="30"/><circle class="hub" cx="${n(cx)}" cy="${n(cy)}" r="25"/>
    <g class="glyph hub" transform="translate(${n(cx - 12)} ${n(cy - 12)})">${svgGlyph(hub.os, 24)}</g>
    <text x="${n(cx + 42)}" y="${n(cy - 2)}" style="text-anchor:start">${esc(hub.name)}</text>
    <text class="msub" x="${n(cx + 42)}" y="${n(cy + 14)}" style="text-anchor:start">${esc(hub.sub)}</text>${nodes}</svg>`;
}

function fixActions(c: Check | undefined): string {
  const first = c?.actions?.[0];
  if (!c || c.ok || !first) return '';
  return `<div class="fixacts"><button class="btn small primary" data-fixcheck="${esc(c.id ?? 'keepon')}">${esc(first.label)}</button></div>`;
}
function allFixable(): Check[] {
  const s = S();
  const list = s.checks.filter((c) => !c.ok && (c.actions ?? []).length > 0);
  const k = s.keepOn.check;
  if (has(s.brain) && !isCloud() && !k.ok && k.actions && !s.done)
    list.push({ ...k, id: 'keepon', title: 'Keep the brain awake', cause: k.detail ?? '' });
  return list;
}
const FIX: { open: string | null; dismissed: Set<string>; timer: ReturnType<typeof setInterval> | undefined } = {
  open: null,
  dismissed: new Set(),
  timer: undefined,
};
function findCheck(id: string | null): Check | null {
  return allFixable().find((c) => c.id === id) ?? null;
}
function openFix(id: string): void {
  const c = findCheck(id);
  if (!c) return;
  const [main, ...rest] = c.actions ?? [];
  if (!main) return;
  FIX.open = id;
  $('fixtitle').textContent = c.title.replace(
    /^Other computers can reach this one$/,
    'Let your other computers reach this one',
  );
  $('fixcause').textContent = (c.cause ?? '') || (c.detail ?? '');
  $('fixbtns').innerHTML =
    `<button class="btn primary" data-fix="${esc(main.id)}">${esc(main.label)}</button>` +
    (has(main.note) ? `<span class="note2">${esc(main.note)}</span>` : '');
  $('fixsteps').innerHTML = (c.steps ?? []).map((t) => `<li>${esc(t)}</li>`).join('');
  $('fixbtns2').innerHTML = rest
    .map((a) => `<button class="btn small" data-fix="${esc(a.id)}">${esc(a.label)}</button>`)
    .join('');
  $details('fixmanual').open = c.perm === true;
  $('fixsum').textContent = c.perm === true ? 'Steps' : "I'd rather do it myself in System Settings";
  $('fixclose').textContent = 'Later';
  $('fixmanual').style.display = (c.steps && c.steps.length > 0) || rest.length > 0 ? '' : 'none';
  $('fixstatus').textContent = '';
  $('fixstatus').className = 'fixstatus';
  if (!$dialog('fixbox').open) $dialog('fixbox').showModal();
  clearInterval(FIX.timer);
  FIX.timer = setInterval(() => {
    void (async () => {
      try {
        const s = await api('/api/setup');
        S().checks = s.checks;
        S().keepOn = s.keepOn;
        const done = c.perm === true ? S().checks.some((x) => x.id === FIX.open && x.ok) : !findCheck(FIX.open);
        if (done) {
          $('fixstatus').textContent = c.perm === true ? `${c.title}: granted. Thank you.` : 'Fixed. Thank you.';
          $('fixstatus').className = 'fixstatus ok';
          const next = c.perm === true ? allFixable().find((x) => x.perm === true) : undefined;
          clearInterval(FIX.timer);
          setTimeout(() => {
            closeFix();
            render();
            const nextId = next?.id,
              nextAction = next?.actions?.[0];
            if (nextId !== undefined && nextAction) {
              openFix(nextId);
              void runFix(nextAction.id);
            }
          }, 1500);
        }
      } catch {}
    })();
  }, 2000);
}
function closeFix(): void {
  clearInterval(FIX.timer);
  if (FIX.open !== null) FIX.dismissed.add(FIX.open);
  FIX.open = null;
  if ($dialog('fixbox').open) $dialog('fixbox').close();
}
function autoFix(): void {
  if (FIX.open !== null || $dialog('copybox').open) return;
  const c = autoFixable(allFixable(), { done: S().done, dismissed: FIX.dismissed });
  if (c?.id !== undefined) openFix(c.id);
}
async function runFix(id: string): Promise<void> {
  const st = $('fixstatus');
  st.className = 'fixstatus';
  st.textContent =
    id.includes('allow') || id.includes('awake') ? 'Enter your Mac password in the window macOS shows…' : 'Opening…';
  try {
    const r = await api<{ ok?: boolean; message?: string }>('/api/setupFix', { id });
    st.textContent = r.message ?? '';
    st.className = 'fixstatus ' + (r.ok === true ? '' : 'bad');
  } catch (error) {
    st.textContent = errMsg(error);
    st.className = 'fixstatus bad';
  }
}

function checkDot(c: Check): string {
  if (c.ok) return I.dotOk;
  return c.optional === true ? I.dotOpt : I.dotBad;
}
function renderChecks(): void {
  const s = S();
  const bad = s.checks.filter((c) => !c.ok && c.optional !== true);
  const sum =
    bad.length > 0
      ? `${I.dotBad}<span><b>${plural(bad.length, 'problem')}</b> on ${esc(s.local)}</span>`
      : `${I.dotOk}<span>${esc(s.local)} is ready</span>`;
  const list = s.checks
    .map(
      (c) => `<div class="chk">${checkDot(c)}<div><div>${esc(c.title)}</div>
      ${c.ok ? '' : `<div class="cause">${esc(c.cause)}</div>${fixActions(c)}${fixBlock(c.fix)}`}</div></div>`,
    )
    .join('');
  const content = `${sum}\n${list}`;
  if (content === CHECKS_DRAWN) return;
  CHECKS_DRAWN = content;
  const d = document.querySelector<HTMLDetailsElement>('#checks details');
  const open = bad.length > 0 || (d ? d.open : false);
  keepFocus($('checks'), () => {
    $('checks').innerHTML =
      `<details ${open ? 'open' : ''}><summary>${sum}${I.chev}</summary><div style="margin-top:8px">${list}</div></details>
    <div class="foot"><button class="linkbtn" data-diag>Copy diagnostics</button><span>Checked again every 10 seconds</span></div>`;
  });
}

const sends = (count: number): string =>
  count
    ? `${plural(count, 'other computer')} ${count === 1 ? 'sends its' : 'send their'} sessions to it.`
    : 'No other computer is connected yet.';
function screenDone(): string {
  if (isCloud()) return screenDoneCloud();
  const s = S(),
    me = thisComputer(),
    brain = s.devices.find((d) => d.name === s.brain);
  const hub = brain ?? me;
  const c = others().filter((d) => d.connected === true).length;
  const can = s.devices.filter((d) => d.self === true || d.connected === true);
  const lead =
    s.migrated === true && !has(s.brain)
      ? 'This panel was in use before the setup page existed. Add your other computers here, and choose the brain.'
      : `The brain is <b>${esc(hub.name)}</b>. ${sends(c)} Add or connect a computer, or change the brain, at any time.`;
  const addBox = ADDING
    ? `<div class="box devrow dev" id="newdev">${devRow({ name: '', os: 'windows' })
        .replace(/^<div class="box devrow dev">/, '')
        .replace(/<button class="btn small ghost rm"[^>]*>Remove<\/button><\/div>$/, '')}
          <button class="btn small primary" id="addsave">Add</button></div>
          <p class="small muted" style="margin:8px 0 0">Names use small letters, digits and dashes, for example work-pc. <button class="linkbtn" id="addcancel">Cancel</button></p>`
    : '<button class="add" id="add">+ Add another computer</button>';
  return `<div class="row" style="justify-content:space-between;align-items:flex-start;gap:16px">
        <div class="grow"><p class="kicker">Setup is done</p><h2>Your computers</h2></div>
        <a class="btn primary" href="/">Open the panel</a></div>
      <p class="lead">${lead}</p>
      ${deviceMap(
        { name: hub.name, os: hub.os, sub: brain ? 'the brain' : 'this computer' },
        s.devices
          .filter((d) => d.name !== hub.name)
          .map((d) => ({ name: d.name, os: d.os, on: d.self === true || d.connected === true })),
      )}
      <div class="stack">
        <div class="box row"><div class="ico on">${glyph(me.os)}</div><div class="grow"><div class="dname">${esc(me.name)}</div><div class="dmeta">${esc(OS[me.os])}, this computer</div></div>
          ${me.name === s.brain ? '<span class="pill ok">The brain</span>' : '<span class="pill ok">This computer</span>'}</div>
        ${others()
          .map((d) => devCard(d))
          .join('')}
      </div>
      <div style="margin-top:10px" id="addbox">${addBox}</div>
      <div class="err" id="err"></div>
      <h3>The brain</h3>
      ${
        CHANGING || !has(s.brain)
          ? brainChange()
          : `<div class="box row"><div class="ico on">${glyph(hub.os)}</div><div class="grow"><div class="dname">${esc(hub.name)}</div>
          <div class="dmeta">${can.length > 1 ? 'Collects the sessions of all your computers.' : 'Collects your sessions.'} It must stay switched on.</div></div>
          <button class="btn small" id="brainchange">Change the brain</button></div>`
      }`;
}
function screenDoneCloud(): string {
  const c = S().cloud,
    count = (c?.approved ?? []).filter((d) => d.self !== true).length;
  return `<div class="row" style="justify-content:space-between;align-items:flex-start;gap:16px">
        <div class="grow"><p class="kicker">Setup is done</p><h2>Your computers</h2></div>
        <a class="btn primary" href="/">Open the panel</a></div>
      <p class="lead">Your brain is in the cloud at <b>${esc(c?.host)}</b>. ${sends(count)} Add a computer, or change the brain, at any time.</p>
      ${cloudMap()}
      ${selfNote()}
      ${recoveryHtml()}
      ${cloudDevicesHtml()}
      <div class="err" id="err"></div>
      <h3>The brain</h3>
      ${
        CHANGING
          ? brainChange()
          : `<div class="box row"><div class="ico on">${glyph('cloud')}</div><div class="grow"><div class="dname">Cloud brain</div>
          <div class="dmeta">${esc(c?.host)}. Always on; your computers connect to it from any network.</div></div>
          <button class="btn small" id="brainchange">Change the brain</button></div>`
      }`;
}
function brainPick(): string {
  const s = S();
  if (PICK !== null && (PICK === 'cloud' || s.devices.some((d) => d.name === PICK))) return PICK;
  return has(s.brain) && !isCloud() ? s.brain : 'cloud';
}
const cloudHub = (): Hub => ({ name: 'Cloud brain', os: 'cloud', sub: S().cloud?.host ?? 'your server' });
function cloudMap(): string {
  const c = S().cloud;
  const nodes = [
    ...(c?.approved ?? []).map((d) => ({ name: d.name, os: d.os, on: cloudOnline(d) })),
    ...(c?.pending ?? []).map((d) => ({ name: d.name, os: d.os, on: false })),
  ];
  return deviceMap(cloudHub(), nodes.slice(0, 6));
}
const linkBox = (): string => {
  const left = S().left;
  if (left)
    return `<div class="linkbox"><label for="link">Join ${esc(left.hub)} again</label>
      <div class="row"><input type="text" id="link" placeholder="ABCD-EFGH-JK" autocomplete="off" spellcheck="false" aria-describedby="linkhelp"><button class="btn primary" id="connect">Join</button></div>
      <p class="small muted" id="linkhelp" style="margin:8px 0 0">On one of your other computers choose Add Computer in All Devices, then paste its code or the whole command here. It works once, for 15 minutes.</p></div>`;
  return `<div class="linkbox"><label for="link">Paste the first-device link from your server</label>
      <div class="row"><input type="text" id="link" placeholder="ccbrain://…/#code=…" autocomplete="off" spellcheck="false" aria-describedby="linkhelp"><button class="btn primary" id="connect">Connect</button></div>
      <p class="small muted" id="linkhelp" style="margin:8px 0 0">On the server run  sudo brain-server first-device  and copy the link it prints. It works once, for 15 minutes, and only for the first computer. More computers join from this one.</p></div>`;
};
function joinBox(): string {
  return joinBoxHtml({ asking: S().asking, notice: S().joinNotice ?? '', icon: I.warn, esc });
}
function installBox(): string {
  const c = S().create;
  const status =
    c?.state === 'refused'
      ? `<div class="note warn" role="alert">${I.warn}<div><p class="t">The brain did not accept this computer</p><p>${esc(c.error)}</p></div></div>`
      : `<p class="small" id="createstatus" role="status"><span class="spin"></span>Waiting for the server at <b>${esc(c?.host)}</b>. This computer joins by itself as soon as the brain answers.${c?.note === undefined ? '' : ` ${esc(c.note)}`}</p>`;
  return `<div class="linkbox" id="createbox"><p class="t" style="margin:0 0 6px">Paste this on your server (Ubuntu 24.04) over SSH:</p>
      ${cmdBlock(c?.command ?? '')}
      <p class="small muted" style="margin:8px 0">It installs the brain with HTTPS. It holds only a fingerprint of this computer's one-time code, so nobody can join with it. The code works once, for 24 hours after the install, and only for the first computer.</p>
      ${status}
      <div class="row" style="gap:8px;margin-top:8px"><button class="btn small" id="createcheck">Check now</button><button class="btn small ghost" id="createcancel">Start over</button></div></div>`;
}
function createBox(): string {
  const c = S().create;
  if (S().asking) return joinBox();
  if (c && (c.state === 'waiting' || c.state === 'refused')) return installBox();
  return `${joinBox()}<div class="linkbox"><label for="brainaddr">No brain yet? Your server's public IP address or domain</label>
      <div class="row"><input type="text" id="brainaddr" placeholder="203.0.113.7 or brain.example.com" autocomplete="off" spellcheck="false" aria-describedby="addrhelp"><button class="btn primary" id="createbrain">Create cloud brain</button></div>
      <p class="small muted" id="addrhelp" style="margin:8px 0 0">A fresh Ubuntu 24.04 server with ports 22, 80 and 443 open. Thoth shows one command to paste on it; this computer then joins by itself.</p></div>`;
}
let RKEY: { key: string; id: string } | null = null;
function recoveryHtml(): string {
  const c = S().cloud;
  const r = c?.recovery;
  if (r !== 'show' && r !== 'ssh') RKEY = null;
  if (r === 'show' || r === 'ssh') {
    const want = c?.recoveryId ?? '';
    if (RKEY?.id !== want) {
      RKEY = null;
      void api<{ key: string; id: string }>('/api/setupRecoveryKey', {})
        .then((k) => {
          if (k.key !== '' && k.id === (S().cloud?.recoveryId ?? '')) {
            RKEY = k;
            render();
          }
        })
        .catch(() => undefined);
    }
    const ssh =
      r === 'ssh'
        ? `<p>Only the brain's first computer saves the key from Thoth, in the hour after it joined. Run this on the server over SSH (it holds only the key's fingerprint), then choose I ran it:</p>
      ${cmdBlock(S().cloud?.recoveryCommand ?? '')}`
        : '';
    return `<div class="note warn" id="recoverybox">${I.warn}<div class="grow"><p class="t">Save your recovery key</p>
      <p>If every computer of yours is lost, it lets a new computer join your brain. Write it down or put it in your password manager, not on this computer. It is shown only until you save it.</p>
      <div class="cmd"><span id="rkey">${esc(RKEY?.key ?? '…')}</span><button class="btn small" id="rkeycopy">Copy</button></div>
      ${ssh}
      <div class="acts"><button class="btn small primary" id="rkeysaved">${r === 'ssh' ? 'I ran it' : 'I saved it'}</button></div></div></div>`;
  }
  if (r === 'none')
    return `<div class="note" id="recoverybox">${I.warn}<div class="grow"><p class="t">Your brain has no recovery key</p>
      <p>If every computer of yours is lost, a recovery key lets a new computer join; every other computer is then disconnected, so keep it offline. It is made on this computer; the brain keeps only a fingerprint.</p>
      <div class="acts"><button class="btn small" id="rkeymake">Make a recovery key</button></div></div></div>`;
  return '';
}
function wireRecovery(): void {
  click(maybe('rkeycopy'), () => copy(RKEY?.key ?? '', maybe('rkeycopy')));
  const saved = maybe('rkeysaved');
  click(saved, () =>
    act(async () => {
      try {
        return await api('/api/setupRecoverySaved', {});
      } catch (error) {
        state = await api('/api/setup').catch(() => state);
        render();
        throw error;
      }
    }, saved),
  );
  const make = maybe('rkeymake');
  click(make, () => act(() => api('/api/setupRecoveryMake', {}), make));
}
function brainChooser(pick: string, manage: boolean): string {
  const connected = `<div class="note ok">${I.ok}<div><p class="t">Connected to your cloud brain</p><p>${esc(S().cloud?.host)}. <button class="linkbtn" id="relinkbtn">Use another link</button></p></div></div>${recoveryHtml()}`;
  let box = '';
  if (pick === 'cloud') {
    if (!isCloud()) box = createBox();
    else box = !manage && !PICK_RELINK ? connected : linkBox();
  }
  const opts = S()
    .devices.map((d) => {
      const ok = d.self === true || d.connected === true;
      let meta: string;
      if (d.self === true) meta = `${esc(d.name)}, ${esc(OS[d.os])}. It must stay on.`;
      else meta = `${esc(OS[d.os])}${ok ? '. It must stay on.' : '. Connect it in step 2 first.'}`;
      return `<label class="opt ${ok ? '' : 'off'}"><input type="radio" name="brain" value="${esc(d.name)}" ${d.name === pick ? 'checked' : ''} ${ok ? '' : 'disabled'}>
      <span class="radio"></span><span class="ico ${ok ? 'on' : ''}">${glyph(d.os)}</span>
      <span class="grow"><span class="dname">${d.self === true ? 'This computer' : esc(d.name)}</span><br><span class="dmeta">${meta}</span></span></label>`;
    })
    .join('');
  return `<div class="stack" role="radiogroup" aria-label="Where is the brain">
    <label class="opt"><input type="radio" name="brain" value="cloud" ${pick === 'cloud' ? 'checked' : ''}><span class="radio"></span><span class="ico on">${glyph('cloud')}</span>
      <span class="grow"><span class="dname">My cloud brain</span> <span class="pill ok">Recommended</span><br><span class="dmeta">Your own server. Always on, reached from any network.</span></span></label>
    ${box}${opts}</div>`;
}
let PICK_RELINK = false;
function brainChange(): string {
  const pick = brainPick();
  const local = pick !== 'cloud';
  return `<p class="muted" style="margin-top:0">${isCloud() ? 'Connect with a new link, or make a computer the brain again.' : 'A cloud brain is always on. A computer must stay switched on.'}</p>
    ${brainChooser(pick, true)}
    ${
      local
        ? `<div class="note warn" style="margin-top:12px">${I.warn}<div><p class="t">The brain must stay on and plugged in.</p><p>When it sleeps or is off, sessions from your other computers stop arriving, and the panel cannot reach them.</p></div></div>
    <label class="ack"><input type="checkbox" id="ack"><span>I will keep the computer I chose switched on and plugged in.</span></label>`
        : ''
    }
    <div class="err" id="brainerr"></div>
    <div class="row" style="margin-top:14px">${has(S().brain) ? '<button class="btn ghost" id="brainno">Cancel</button>' : ''}${local ? '<button class="btn primary" id="brainyes">Use this computer as the brain</button>' : ''}</div>`;
}
function selfNote(): string {
  const c = S().cloud;
  if (!c) return '';
  const me = c.self ?? {};
  if (has(me.error))
    return `<div class="note warn" style="margin-bottom:16px">${I.warn}<div><p class="t">${esc(S().local)} is not sending its sessions</p><p>${esc(me.error)}</p></div></div>`;
  const p = me.push;
  let line = 'It sends its sessions every 5 minutes.';
  if (me.pushing === true && !p) line = 'It is sending its sessions now…';
  else if (p?.ok === true)
    line = `It sends its sessions every 5 minutes.${p.sessions === undefined ? '' : ` The brain has ${plural(p.sessions, 'session')} from it.`}`;
  else if (p) line = `The last send failed: ${p.message ?? ''}. It tries again in 5 minutes.`;
  const failed = p ? !p.ok : false;
  return `<div class="note ${failed ? 'warn' : 'ok'}" style="margin-bottom:16px">${failed ? I.warn : I.ok}<div><p class="t">This computer (${esc(S().local)}) is connected to the cloud brain</p><p>${esc(line)}</p></div></div>`;
}
function digitsHtml(d: CloudDevice): string {
  const g = d.digits ?? '';
  return /^\d{6}$/.test(g)
    ? `<div class="digits" data-testid="join.digits.${esc(d.name)}">${g.slice(0, 3)} ${g.slice(3)}</div><div class="dmeta">Approve only if this computer shows the same digits.</div>`
    : '';
}
function askCard(d: CloudDevice, later: boolean): string {
  return `<div class="box asking"><div class="row"><div class="ico">${glyph(d.os)}</div>
    <div class="grow"><div class="dname">${esc(d.name)} <b>wants to join</b></div><div class="dmeta">${esc(OS[d.os] ?? 'Unknown system')}${has(d.host) ? `, computer name ${esc(d.host)}` : ''}</div>${digitsHtml(d)}</div>
    <div class="decide"><button class="btn small primary" data-decide="approve" data-id="${esc(d.id)}" data-digits="${esc(d.digits ?? '')}">Approve</button><button class="btn small" data-decide="ignore" data-id="${esc(d.id)}">Ignore</button>${later ? '' : `<button class="btn small ghost" data-decide="later" data-id="${esc(d.id)}">Later</button>`}</div></div></div>`;
}
const cloudOnline = (d: CloudDevice): boolean => d.self === true || presence(d) === 'online';
function cloudStatus(d: CloudDevice): string {
  const t = d.self === true ? 'Online' : presenceText(d, ago);
  return t ? `, ${esc(t)}` : '';
}
function cloudDevicesHtml(): string {
  const c = S().cloud;
  if (!c) return '';
  let h = '';
  if (!c.up)
    h += `<div class="note bad" role="alert">${I.bad}<div><p class="t">Your cloud brain does not answer</p><p>${esc(c.error)}</p><div class="acts"><button class="linkbtn" data-diag>Copy diagnostics</button></div></div></div>`;
  const pend = c.pending ?? [],
    later = c.later ?? [],
    appr = c.approved ?? [],
    ign = c.ignored ?? [];
  h +=
    `<h3>Wants to join</h3>` +
    (pend.length > 0
      ? `<div class="stack">${pend.map((d) => askCard(d, false)).join('')}</div>`
      : '<div class="list"><div class="none"><b>No computer is asking to join</b>Run the command below on a computer. It appears here within a few seconds.</div></div>');
  if (later.length > 0)
    h += `<details class="fold"><summary>Asked earlier (${n(later.length)})</summary><div class="stack">${later.map((d) => askCard(d, true)).join('')}</div></details>`;
  const live = CODE && CODE.expires > Date.now() ? CODE : null;
  h += `<h3>Add a computer</h3><p class="muted" style="margin-top:0">On the other computer, open a terminal, paste this command and press Enter. It needs Python 3.</p>
    <p class="oslabel">Mac or Linux (Terminal)</p>${cmdBlock(c.commands.posix)}
    <p class="oslabel">Windows (PowerShell)</p>${cmdBlock(c.commands.windows)}
    <details class="fold" id="codefold" ${live || CODE_ERR ? 'open' : ''}><summary>Get a pre-approved code (the computer joins without asking)</summary>
      <div class="row"><input type="text" id="codename" placeholder="Name, for example work-pc" autocomplete="off" spellcheck="false" aria-label="Computer name" style="flex:1;min-width:180px"><button class="btn small primary" id="codego">Get code</button></div>
      ${CODE_ERR ? `<div style="margin-top:10px">${errBox(CODE_ERR, 'Could not make a code')}</div>` : ''}
      ${
        live
          ? `<div class="how"><p style="margin:0">On <b>${esc(live.device)}</b>, run:</p><p class="oslabel">Mac or Linux</p>${cmdBlock(live.commands.posix)}<p class="oslabel">Windows</p>${cmdBlock(live.commands.windows)}
        <p class="small muted" style="margin:8px 0 0">Code <b>${esc(live.code)}</b>. It works once, for <span data-exp="${n(live.expires)}">${left(live.expires)}</span>.</p></div>`
          : ''
      }
    </details>`;
  h +=
    '<h3>Your computers</h3>' +
    (appr.length > 0
      ? `<div class="stack">${appr
          .map(
            (
              d,
            ) => `<div class="box"><div class="row"><div class="ico ${cloudOnline(d) ? 'on' : ''}">${glyph(d.os)}</div>
      <div class="grow"><div class="dname">${esc(d.name)}</div><div class="dmeta">${esc((OS[d.os] ?? d.os) || 'Unknown system')}${d.self === true ? ', this computer' : ''}${cloudStatus(d)}</div></div>
      <div class="dact"><span class="pill ${cloudOnline(d) ? 'ok' : ''}"><span class="d"></span>${plural(d.sessions, 'session')}</span></div></div>
      ${has(d.error) ? `<p class="small" style="color:var(--red);margin:8px 0 0">${esc(d.error)}</p>` : ''}</div>`,
          )
          .join('')}</div>`
      : '<div class="list"><div class="none"><b>No computer has joined yet</b>Approved computers appear here.</div></div>');
  if (ign.length > 0)
    h += `<details class="fold"><summary>Ignored (${n(ign.length)})</summary><div class="stack">${ign
      .map(
        (d) => `<div class="box"><div class="row"><div class="ico">${glyph(d.os)}</div>
      <div class="grow"><div class="dname">${esc(d.name)}</div><div class="dmeta">${esc(OS[d.os] ?? 'Unknown system')}${has(d.host) ? `, computer name ${esc(d.host)}` : ''}. It cannot join until you choose Unignore.</div></div>
      <button class="btn small" data-decide="unignore" data-id="${esc(d.id)}">Unignore</button></div></div>`,
      )
      .join('')}</div></details>`;
  return h;
}
function showProblem(p: Problem): void {
  clearInterval(FIX.timer);
  FIX.open = null;
  $('fixtitle').textContent = (p.title ?? '') || 'Could not connect';
  $('fixcause').textContent = p.error ?? '';
  $('fixbtns').innerHTML = '<button class="btn primary" id="relink">Paste the link again</button>';
  $('fixsteps').innerHTML = (p.steps ?? []).map((t) => `<li>${esc(t)}</li>`).join('');
  $('fixbtns2').innerHTML = '<button class="linkbtn" data-diag>Copy diagnostics</button>';
  $('fixsum').textContent = 'What to check';
  $('fixclose').textContent = 'Close';
  $details('fixmanual').open = false;
  $('fixmanual').style.display = (p.steps ?? []).length > 0 ? '' : 'none';
  $('fixstatus').textContent = '';
  $('fixstatus').className = 'fixstatus';
  if (!$dialog('fixbox').open) $dialog('fixbox').showModal();
}
async function connectCloud(after: (() => void) | null): Promise<void> {
  const b = $button('connect'),
    input = $input('link');
  const link = input.value.trim();
  if (!link) {
    input.focus();
    showProblem({
      title: S().left ? 'Paste the code first' : 'Paste the first-device link first',
      error: S().left
        ? 'On one of your other computers choose Add Computer in All Devices, then paste its code here.'
        : 'Copy the line that starts with ccbrain:// from your server, then paste it here.',
    });
    return;
  }
  b.disabled = true;
  b.innerHTML = '<span class="spin"></span>Checking…';
  try {
    state = await api('/api/setupCloudConnect', { link });
    PICK = null;
    PICK_RELINK = false;
    if (after) after();
    render();
  } catch (error) {
    b.disabled = false;
    b.textContent = 'Connect';
    showProblem(
      (error instanceof ApiError ? error.problem : undefined) ?? { title: 'Could not connect', error: errMsg(error) },
    );
  }
}
async function joinBrain(after: (() => void) | null): Promise<void> {
  const b = $button('joinbrain'),
    input = $input('joinaddr');
  const text = input.value.trim();
  if (!text) {
    input.focus();
    showProblem({
      title: 'Paste the brain address first',
      error: 'Paste the address of your brain, or the command from Add Computer on one of your computers.',
    });
    return;
  }
  b.disabled = true;
  b.innerHTML = '<span class="spin"></span>Asking…';
  try {
    state = await api('/api/setupJoin', { text });
    PICK = null;
    PICK_RELINK = false;
    if (after) after();
    render();
  } catch (error) {
    b.disabled = false;
    b.textContent = 'Join';
    showProblem(
      (error instanceof ApiError ? error.problem : undefined) ?? { title: 'Could not join', error: errMsg(error) },
    );
  }
}
function wireBrainChooser(manage: boolean): void {
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name=brain]'))
    r.addEventListener('change', () => {
      PICK = r.value;
      render();
    });
  const c = maybe('connect');
  if (c) {
    c.addEventListener('click', () => {
      void connectCloud(
        manage
          ? () => {
              CHANGING = false;
            }
          : null,
      );
    });
    $input('link').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') c.click();
    });
  }
  const join = maybe('joinbrain');
  if (join) {
    click(join, () =>
      joinBrain(
        manage
          ? () => {
              CHANGING = false;
            }
          : null,
      ),
    );
    $input('joinaddr').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') join.click();
    });
  }
  const jc = maybe('joincheck');
  click(jc, () => act(() => api('/api/setupJoinCheck', {}), jc));
  const jx = maybe('joincancel');
  click(jx, () => act(() => api('/api/setupJoinCancel', {}), jx));
  const addr = maybe('brainaddr');
  const create = maybe('createbrain');
  if (addr instanceof HTMLInputElement && create) {
    click(create, () => act(() => api('/api/setupCreateBrain', { address: addr.value }), create));
    addr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') create.click();
    });
  }
  const check = maybe('createcheck');
  click(check, () => act(() => api('/api/setupCreateBrainCheck', {}), check));
  const cancel = maybe('createcancel');
  click(cancel, () => act(() => api('/api/setupCreateBrainCancel', {}), cancel));
  const rl = maybe('relinkbtn');
  if (rl)
    rl.addEventListener('click', () => {
      PICK_RELINK = true;
      render();
      maybe('link')?.focus();
    });
}
function wireCloudCode(): void {
  const g = maybe('codego');
  if (!(g instanceof HTMLButtonElement)) return;
  const go = async (): Promise<void> => {
    g.disabled = true;
    CODE_ERR = '';
    try {
      CODE = await api<Code>('/api/setupCloudCode', { name: $input('codename').value });
    } catch (error) {
      CODE = null;
      CODE_ERR = errMsg(error);
    }
    render();
  };
  g.addEventListener('click', () => {
    void go();
  });
  $input('codename').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void go();
  });
}

function devRow(d: { name: string; os: string }): string {
  const id = Math.random().toString(36).slice(2, 8);
  return `<div class="box devrow dev"><input type="text" class="name" placeholder="Name, for example work-pc" value="${esc(d.name)}" aria-label="Computer name" autocomplete="off" spellcheck="false">
    <span class="seg" role="radiogroup" aria-label="Operating system">${OS_CHOICES.map((k): [string, string] => [
      k,
      OS[k] ?? k,
    ])
      .map(
        ([k, v]) =>
          `<label><input type="radio" name="os-${id}" value="${k}" ${d.os === k ? 'checked' : ''}><span>${v}</span></label>`,
      )
      .join('')}</span>
    <button class="btn small ghost rm" aria-label="Remove ${esc(d.name || 'this computer')}">Remove</button></div>`;
}
function left(exp: number): string {
  const s = Math.max(0, Math.round((exp - Date.now()) / 1000));
  return s >= 60 ? `${n(Math.ceil(s / 60))} more minutes` : `${n(s)} more seconds`;
}
function devCard(d: Device): string {
  const p = PAIRS[d.name],
    live = (x: { expires: number } | null | undefined): boolean => !!x && x.expires > Date.now();
  let pill: string, btn: string;
  if (d.connected === true) {
    pill = `<span class="pill ok"><span class="d"></span>Connected, ${plural(d.sessions ?? 0, 'session')}</span>`;
    btn = '';
  } else if (live(d.pairing)) {
    pill = '<span class="pill wait"><span class="d"></span>Waiting for the computer</span>';
    btn = `<button class="btn small pair" data-dev="${esc(d.name)}">New code</button>`;
  } else {
    pill =
      d.revoked === true
        ? '<span class="pill bad"><span class="d"></span>Disconnected</span>'
        : '<span class="pill"><span class="d"></span>Not connected</span>';
    btn = `<button class="btn small primary pair" data-dev="${esc(d.name)}">Get join command</button>`;
  }
  const meta =
    d.connected === true
      ? `${esc(OS[d.os])}${nonZero(d.lastSeen) ? `, last sent ${ago(d.lastSeen)}` : ''}`
      : esc(OS[d.os]);
  let body = '';
  const pairErr = PAIR_ERR[d.name];
  if (has(pairErr))
    body = `<div style="margin-top:12px">${errBox(pairErr, `Could not make a join command for ${d.name}`)}</div>`;
  else if (d.connected !== true && p && live(p)) {
    const cmd = d.os === 'windows' ? p.commands.windows : p.commands.posix;
    let term = 'a <b>terminal</b>';
    if (d.os === 'windows') term = '<b>PowerShell</b> (Start menu, type PowerShell)';
    else if (d.os === 'macos') term = '<b>Terminal</b> (Spotlight, type Terminal)';
    const reach =
      p.addresses.length > 1
        ? ` If ${esc(d.name)} cannot reach this computer, replace ${esc(p.addresses[0])} with ${p.addresses
            .slice(1)
            .map((a) => esc(a))
            .join(' or ')}.`
        : '';
    body = `<div class="how"><ol>
        <li>On <b>${esc(d.name)}</b>, open ${term}.</li>
        <li>Paste this command and press Enter:${cmdBlock(cmd)}</li>
        <li>Come back here. This card turns green when ${esc(d.name)} is connected.</li></ol>
      <p class="small muted" style="margin:8px 0 0">Code <b>${esc(p.code)}</b>. It works once, for <span data-exp="${n(p.expires)}">${left(p.expires)}</span>.${reach}</p></div>`;
  } else if (d.connected !== true && live(d.pairing)) {
    body =
      '<p class="small muted" style="margin:10px 0 0">A code was made earlier. If you no longer have the command, choose New code.</p>';
  } else if (d.connected !== true && p) {
    body =
      '<p class="small muted" style="margin:10px 0 0">The code expired. Choose Get join command for a new one.</p>';
  }
  return `<div class="box"><div class="row"><div class="ico ${d.connected === true ? 'on' : ''}">${glyph(d.os)}</div>
    <div class="grow"><div class="dname">${esc(d.name)}</div><div class="dmeta">${meta}</div></div><div class="dact">${pill}${btn}</div></div>${body}</div>`;
}

function outRow(r: OutsideRow): string {
  const m = MOVE[r.sid];
  let act: string;
  if (m?.state === 'done') act = `<span class="pill ok">${I.check} In the panel</span>`;
  else if (!r.ok) act = '<span class="pill bad">Cannot move</span>';
  else if (m?.state === 'moving') act = '<button class="btn small" disabled><span class="spin"></span>Moving…</button>';
  else
    act = `<button class="btn small primary movein" data-sid="${esc(r.sid)}">${m?.state === 'error' ? 'Try again' : 'Move into the panel'}</button>`;
  let msg = '';
  if (m?.state === 'error') msg = `<div class="msg">${errBox(m.msg ?? '', `Could not move ${r.name}`)}</div>`;
  else if (m?.state === 'done')
    msg = `<div class="msg ok">Moved. ${r.move === 'attach' ? 'The background job keeps running; the panel is attached to it.' : 'The conversation continues in the panel.'}</div>`;
  else if (!r.ok) msg = `<div class="msg bad">${esc(r.problem)}</div>`;
  else if (r.move === 'attach') msg = `<div class="msg muted">${esc(r.moveText)}</div>`;
  return `<div class="item"><div class="ico">${glyph('session')}</div>
      <div class="grow"><div class="dname">${esc(r.name)}${agentPill(r.agent)}</div>
        ${has(r.title) ? `<div class="dmeta" style="color:var(--text)">${esc(r.title)}</div>` : ''}
        <div class="dmeta">${esc((r.shown ?? '') || r.folder)}. ${r.kind === 'background' ? 'Background job' : esc(r.status)}.</div></div>
      <div class="dact">${act}</div>${msg}</div>`;
}
function outList(): string {
  if (!O)
    return '<div class="list"><div class="item"><div class="grow"><div class="skel" style="width:70%"></div></div></div></div>';
  if (has(O.error)) return '';
  const rows = O.outside;
  if (rows.length === 0)
    return '<div class="list"><div class="none"><b>No Claude Code, Codex, oh-my-pi or OpenCode sessions are open outside the panel</b>Nothing to move. New sessions you start in the panel stay there.</div></div>';
  return `<p class="small muted" style="margin:-4px 0 10px">Moving a session closes it where it runs now and opens the same conversation in the panel. Nothing is lost.</p>
    <div class="list">${rows.map((r) => outRow(r)).join('')}</div>`;
}

function showErr(msg: string): void {
  const e = maybe('err');
  if (e) {
    e.innerHTML = errBox(msg);
    e.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}
async function act(fn: () => Promise<Setup>, btn?: HTMLElement | null): Promise<void> {
  const e = maybe('err');
  if (e) e.innerHTML = '';
  if (btn instanceof HTMLButtonElement) btn.disabled = true;
  ACTS++;
  try {
    state = await fn();
    ACTS++;
    render();
  } catch (error) {
    if (btn instanceof HTMLButtonElement) btn.disabled = false;
    showErr(errMsg(error));
  }
}
const click = (el: HTMLElement | null, fn: () => unknown): void => {
  if (el)
    el.onclick = () => {
      void fn();
    };
};
function checkedOs(r: Element): string {
  return r.querySelector<HTMLInputElement>('.seg input:checked')?.value ?? '';
}
function nameOf(r: Element): string {
  return r.querySelector<HTMLInputElement>('.name')?.value ?? '';
}
const KIT: Kit = { esc, glyph, osName: (os) => OS[os] ?? (os || 'Unknown system'), warn: I.warn, bad: I.bad };
const NO_ASK = { hub: '', device: '', digits: '' };

function startScreen(): string {
  const s = S();
  const left = s.left?.hub ?? '';
  return startHtml(
    {
      local: s.local,
      os: thisComputer().os,
      left,
      brain: has(s.brain) && !isCloud() ? s.brain : '',
      address: LAST_ADDRESS || (left === '' ? '' : `https://${left}`),
      busy: BUSY === 'join' || BUSY === 'local' || BUSY === 'server' ? BUSY : '',
      server: SERVER_OPEN,
      joinProblem: JOIN_PROBLEM,
      createProblem: CREATE_PROBLEM,
      notice: s.joinNotice ?? '',
    },
    KIT,
  );
}
function installScreen(): string {
  return `<div class="hero"><h2>Install the brain on your server</h2>
      <p class="lead">Paste one command on the server. ${esc(S().local)} then joins the new brain by itself.</p></div>
    ${installBox()}<div class="err" id="err"></div>`;
}
function awakeNote(): string {
  const s = S(),
    c = s.keepOn.check,
    brain = s.devices.find((d) => d.name === s.brain) ?? thisComputer();
  if (brain.self !== true)
    return `<div class="note">${I.info}<div><p class="t">Check the sleep setting on ${esc(brain.name)}</p><p>${esc(SLEEP_ADVICE[brain.os] ?? SLEEP_ADVICE['linux'])}</p></div></div>`;
  if (c.ok)
    return `<div class="note ok">${I.ok}<div><p class="t">The sleep setting is good</p><p>${esc(c.detail)}</p></div></div>`;
  return `<div class="note">${I.info}<div><p class="t">${esc(c.detail)}</p><p>Your other computers can send their sessions here only while this computer is awake.</p>${fixActions({ ...c, id: 'keepon' })}${fixBlock(c.fix)}</div></div>`;
}
function selfProblem(): string {
  const e = S().cloud?.self?.error;
  return has(e)
    ? `<div class="note warn">${I.warn}<div><p class="t">${esc(S().local)} is not sending its sessions</p><p>${esc(e)}</p></div></div>`
    : '';
}
function recoveryFirst(): string {
  const r = S().cloud?.recovery;
  return r === 'show' || r === 'ssh' ? recoveryHtml() : '';
}
function outsideHtml(): string {
  if (!O || has(O.error) || O.outside.length === 0) return '';
  return `<h3>Open in other windows on ${esc(S().local)}</h3>${outList()}`;
}
function outsideDrawn(): string {
  OUTSIDE_DRAWN = outsideHtml();
  return OUTSIDE_DRAWN;
}
const moving = (): boolean => moveRuns(Object.values(MOVE), performance.now());
function presenceOf(d: CloudDevice): Presence {
  return d.self === true ? 'self' : presence(d);
}
function readyScreen(): string {
  const s = S(),
    c = s.cloud;
  let kind: 'cloud' | 'local' | 'other' = 'other';
  if (isCloud()) kind = 'cloud';
  else if (s.brain === s.local) kind = 'local';
  const computers: Computer[] = (c?.approved ?? []).map((d) => ({ name: d.name, os: d.os, presence: presenceOf(d) }));
  const named = kind === 'cloud' ? (c?.self?.device ?? '') : '';
  return readyHtml(
    {
      kind,
      local: named === '' ? s.local : named,
      brain: s.brain ?? '',
      host: c?.host ?? '',
      computers,
      down: kind === 'cloud' && c?.up === false ? (c.error ?? '') : '',
      busy: BUSY === 'finish',
      held: moving(),
      problem: READY_PROBLEM,
      above: kind === 'cloud' ? `${selfProblem()}${recoveryFirst()}` : awakeNote(),
      below: `<div id="outside">${outsideDrawn()}</div>`,
    },
    KIT,
  );
}
const FIRST_SCREENS: Record<FirstScreen, () => string> = {
  start: startScreen,
  waiting: () => waitingHtml(S().asking ?? NO_ASK, BUSY === 'cancel', KIT),
  install: installScreen,
  ready: readyScreen,
};

const focusMark = (el: HTMLElement): string =>
  JSON.stringify([
    el.tagName,
    el.id,
    el.textContent.trim(),
    el.dataset,
    el.getAttribute('name'),
    el.getAttribute('value'),
    el.getAttribute('aria-label'),
  ]);
const textField = (el: Element): boolean =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text');
function keepFocus(root: HTMLElement, draw: () => void): void {
  const active = document.activeElement;
  const held = active instanceof HTMLElement && root.contains(active) && active.matches(CONTROLS) ? active : null;
  used(held);
  const mark = held && !textField(held) ? focusMark(held) : '';
  draw();
  if (mark === '') return;
  const controls = [...root.querySelectorAll<HTMLElement>(CONTROLS)];
  const el =
    controls[
      sameControl(
        controls.map((c) => focusMark(c)),
        mark,
      )
    ];
  if (el && !el.matches(':disabled')) el.focus({ preventScroll: true });
}
function keepFields(draw: () => void): void {
  const active = document.activeElement;
  const fields = [...document.querySelectorAll<HTMLInputElement>('#view input[type=text][id]')].map((el) => ({
    id: el.id,
    value: el.value,
    focus: active === el,
    start: el.selectionStart,
    end: el.selectionEnd,
  }));
  keepFocus($('view'), draw);
  for (const f of fields) {
    const el = maybe(f.id);
    if (!(el instanceof HTMLInputElement)) continue;
    el.value = f.value;
    if (f.focus && !el.disabled) {
      el.focus();
      el.setSelectionRange(f.start, f.end);
    }
  }
}
function focusField(id: string, select = false): void {
  const el = maybe(id);
  if (!(el instanceof HTMLInputElement) || el.disabled) return;
  el.focus();
  if (select) el.select();
}
function entered(screen: FirstScreen, moved: boolean): void {
  const view = $('view');
  view.classList.remove('enter');
  if (moved) {
    view.getBoundingClientRect();
    view.classList.add('enter');
    window.scrollTo({ top: 0 });
  }
  if (screen === 'ready') {
    if (!O) void loadOutside();
    maybe('finish')?.focus();
    UNTOUCHED = true;
    READY_AT = performance.now();
  }
  if (screen === 'start' && matchMedia('(pointer: fine)').matches && !$dialog('fixbox').open) focusField('joinaddr');
}
function renderFirst(probs: string): void {
  const screen = firstScreen(S(), CHOOSING);
  keepFields(() => {
    $('view').innerHTML = probs + FIRST_SCREENS[screen]();
  });
  wireFirst(screen);
  if (screen === SHOWN) return;
  const moved = SHOWN !== '';
  SHOWN = screen;
  entered(screen, moved);
}
const problemOf = (error: unknown): Problem =>
  (error instanceof ApiError ? error.problem : undefined) ?? { error: errMsg(error) };

async function joinFirst(): Promise<void> {
  if (BUSY !== '') return;
  const text = $input('joinaddr').value.trim();
  CREATE_PROBLEM = null;
  if (!text) {
    JOIN_PROBLEM = {
      title: 'Paste the address first',
      error: 'Type or paste the address of your brain, for example https://brain.example.com.',
    };
    render();
    focusField('joinaddr');
    return;
  }
  BUSY = 'join';
  JOIN_PROBLEM = null;
  LAST_ADDRESS = text;
  ACTS++;
  render();
  try {
    state = await api('/api/setupJoin', { text });
    CHOOSING = false;
    if (!S().asking) LAST_ADDRESS = '';
  } catch (error) {
    JOIN_PROBLEM = problemOf(error);
  }
  BUSY = '';
  ACTS++;
  render();
  if (JOIN_PROBLEM) focusField('joinaddr', true);
}
async function useLocal(): Promise<void> {
  if (BUSY !== '') return;
  const s = S();
  if (s.brain === s.local && s.keepOn.ack) {
    CHOOSING = false;
    render();
    return;
  }
  BUSY = 'local';
  JOIN_PROBLEM = null;
  CREATE_PROBLEM = null;
  ACTS++;
  render();
  try {
    await api('/api/setupBrain', { device: s.local });
    state = await api('/api/setupKeepOn', { ack: true });
    CHOOSING = false;
  } catch (error) {
    CREATE_PROBLEM = problemOf(error);
    state = await api('/api/setup').catch(() => state);
  }
  BUSY = '';
  ACTS++;
  render();
}
async function createServer(): Promise<void> {
  if (BUSY !== '') return;
  const address = $input('brainaddr').value.trim();
  JOIN_PROBLEM = null;
  if (!address) {
    CREATE_PROBLEM = {
      title: 'Type the server address first',
      error: 'Type the public IP address or the domain of your server.',
    };
    render();
    focusField('brainaddr');
    return;
  }
  BUSY = 'server';
  CREATE_PROBLEM = null;
  ACTS++;
  render();
  try {
    state = await api('/api/setupCreateBrain', { address });
    CHOOSING = false;
  } catch (error) {
    CREATE_PROBLEM = problemOf(error);
  }
  BUSY = '';
  ACTS++;
  render();
  if (CREATE_PROBLEM) focusField('brainaddr', true);
}
function waitNoteHtml(text: string, bad: boolean): string {
  return bad
    ? `<div class="note bad" role="alert">${I.bad}<div><p>${esc(text)}</p></div></div>`
    : `<p class="small muted center" role="status">${esc(text)}</p>`;
}
async function checkJoin(): Promise<void> {
  if (BUSY !== '') return;
  const b = $button('joincheck');
  b.disabled = true;
  ACTS++;
  let note = waitNoteHtml('Not approved yet. Choose Approve on one of your other computers.', false);
  try {
    state = await api('/api/setupJoinCheck', {});
  } catch (error) {
    note = waitNoteHtml(errMsg(error), true);
  }
  ACTS++;
  render();
  const box = maybe('waiterr');
  if (box) box.innerHTML = note;
}
async function cancelJoin(): Promise<void> {
  if (BUSY !== '') return;
  BUSY = 'cancel';
  ACTS++;
  render();
  let failed = '';
  try {
    state = await api('/api/setupJoinCancel', {});
  } catch (error) {
    failed = errMsg(error);
  }
  BUSY = '';
  ACTS++;
  render();
  const box = maybe('waiterr');
  if (box && failed !== '') box.innerHTML = waitNoteHtml(failed, true);
}
async function finishFirst(): Promise<void> {
  if (BUSY !== '' || moving() || performance.now() - READY_AT < READY_SETTLE_MS) return;
  BUSY = 'finish';
  READY_PROBLEM = '';
  ACTS++;
  render();
  try {
    if (!isCloud() && !S().keepOn.ack) await api('/api/setupKeepOn', { ack: true });
    await api('/api/setupFinish', {});
    location.href = '/';
    return;
  } catch (error) {
    READY_PROBLEM = errMsg(error);
  }
  BUSY = '';
  ACTS++;
  render();
}
function onEnter(id: string, go: () => unknown): void {
  $input(id).addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && !e.repeat) void go();
  });
}
function wireFirst(screen: FirstScreen): void {
  if (screen === 'start') {
    click($('joinbrain'), joinFirst);
    onEnter('joinaddr', joinFirst);
    click($('uselocal'), useLocal);
    click($('useserver'), () => {
      SERVER_OPEN = !SERVER_OPEN;
      render();
      if (SERVER_OPEN) focusField('brainaddr');
    });
    click($('createbrain'), createServer);
    onEnter('brainaddr', createServer);
    click(maybe('keepbrain'), () => {
      CHOOSING = false;
      render();
    });
  } else if (screen === 'waiting') {
    click($('joincheck'), checkJoin);
    click($('joincancel'), cancelJoin);
  } else if (screen === 'install') {
    const check = maybe('createcheck');
    click(check, () => act(() => api('/api/setupCreateBrainCheck', {}), check));
    const cancel = maybe('createcancel');
    click(cancel, () => act(() => api('/api/setupCreateBrainCancel', {}), cancel));
  } else {
    click($('finish'), finishFirst);
    click(maybe('choose'), () => {
      CHOOSING = true;
      READY_PROBLEM = '';
      render();
    });
    wireMoves();
  }
}
function wirePairing(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>('.pair'))
    click(b, async () => {
      const dev = b.dataset['dev'] ?? '';
      b.disabled = true;
      PAIR_ERR[dev] = undefined;
      try {
        PAIRS[dev] = await api<Pair>('/api/setupPair', { device: dev });
        state = await api('/api/setup');
      } catch (error) {
        PAIR_ERR[dev] = errMsg(error);
      }
      render();
    });
}
function wireManage(): void {
  wirePairing();
  wireCloudCode();
  wireBrainChooser(true);
  click(maybe('add'), () => {
    ADDING = true;
    render();
    document.querySelector<HTMLElement>('#newdev .name')?.focus();
  });
  click(maybe('addcancel'), () => {
    ADDING = false;
    render();
  });
  click(maybe('addsave'), () => {
    const r = $('newdev');
    const add = { name: nameOf(r), os: checkedOs(r) };
    const list = others()
      .map((d) => ({ name: d.name, os: d.os }))
      .concat([add]);
    return act(async () => {
      const s = await api('/api/setupDevices', { devices: list });
      ADDING = false;
      return s;
    }, maybe('addsave'));
  });
  click(maybe('brainchange'), () => {
    CHANGING = true;
    PICK = null;
    render();
  });
  click(maybe('brainno'), () => {
    CHANGING = false;
    PICK = null;
    render();
  });
  click(maybe('brainyes'), async () => {
    const dev = document.querySelector<HTMLInputElement>('input[name=brain]:checked')?.value;
    const box = $('brainerr');
    if (!$input('ack').checked) {
      box.innerHTML = `<div class="note warn" role="alert">${I.warn}<div><p>Tick the box to confirm that the brain stays on.</p></div></div>`;
      return;
    }
    if (
      isCloud() &&
      !confirm(
        'Stop using your cloud brain? This panel forgets its link. Computers that joined the cloud brain keep sending to it, not to this computer.',
      )
    )
      return;
    const b = $button('brainyes');
    b.disabled = true;
    try {
      await api('/api/setupBrain', { device: dev });
      state = await api('/api/setupKeepOn', { ack: true });
      CHANGING = false;
      PICK = null;
      render();
    } catch (error) {
      b.disabled = false;
      box.innerHTML = errBox(errMsg(error));
    }
  });
}
function wireMoves(): void {
  for (const b of document.querySelectorAll<HTMLElement>('.movein'))
    click(b, async () => {
      const sid = b.dataset['sid'] ?? '';
      MOVE[sid] = { state: 'moving', since: performance.now() };
      setTimeout(renderOutside, MOVE_LOCK_MS);
      renderOutside();
      try {
        await api('/api/setupMoveIn', { sid });
        MOVE[sid] = { state: 'done' };
      } catch (error) {
        MOVE[sid] = { state: 'error', msg: errMsg(error) };
      }
      renderOutside();
    });
}
const frozen = (): boolean => FROZEN;
async function loadOutside(): Promise<void> {
  if (frozen()) return;
  let o: Outside;
  try {
    o = await api<Outside>('/api/setupOutside');
    for (const [sid, m] of Object.entries(MOVE)) {
      if (m?.state !== 'done' || !O || o.outside.some((r) => r.sid === sid)) continue;
      const r = O.outside.find((x) => x.sid === sid);
      if (r) o.outside.push(r);
    }
  } catch (error) {
    o = { error: errMsg(error), outside: [] };
  }
  if (frozen()) return;
  O = o;
  renderOutside();
}
function renderOutside(): void {
  const el = maybe('outside');
  if (!el) return;
  const finish = maybe('finish');
  if (finish instanceof HTMLButtonElement) finish.disabled = BUSY === 'finish' || moving();
  const html = outsideHtml();
  if (html === OUTSIDE_DRAWN) return;
  OUTSIDE_DRAWN = html;
  keepFocus(el, () => {
    el.innerHTML = html;
  });
  wireMoves();
}

function placeChecks(first: boolean): void {
  const machine = document.querySelector('.machine');
  const home = document.querySelector(first ? '.app' : '.rail');
  if (machine && home && machine.parentElement !== home) home.append(machine);
}
function render(): void {
  const s = S();
  const app = document.querySelector('.app');
  app?.classList.remove('loading');
  app?.classList.toggle('first', !s.done);
  placeChecks(!s.done);
  renderChecks();
  const bad = s.checks.filter((c) => !c.ok && c.optional !== true);
  const probs =
    bad.length > 0
      ? `<div class="note bad probs" role="alert">${I.bad}<div><p class="t">${esc(s.local)} has ${plural(bad.length, 'problem')}: ${bad.map((c) => esc(c.title)).join(', ')}</p>
    <p>The panel cannot work fully until ${bad.length === 1 ? 'it is' : 'they are'} fixed. The cause and the fix are under "This computer". <button class="linkbtn" data-showchecks>Show the fix</button></p></div></div>`
      : '';
  if (s.done) {
    const block =
      (s.confirmBlock ?? '') === ''
        ? ''
        : `<div class="note" role="note" style="margin-bottom:12px">${I.info}<div><p>${esc(s.confirmBlock ?? '')}: Approve and codes are off on this computer.</p></div></div>`;
    SHOWN = '';
    $('view').classList.remove('enter');
    keepFocus($('view'), () => {
      $('view').innerHTML = probs + askingNoteHtml(s.asking, I.warn, esc) + block + screenDone();
    });
    wireManage();
  } else renderFirst(probs);
  wireRecovery();
  blockGuarded();
  setTimeout(autoFix, 400);
}

function used(target: EventTarget | null): void {
  const control = target instanceof Element ? target.closest(CONTROLS) : null;
  if (control && control.id !== 'finish') UNTOUCHED = false;
}
document.addEventListener('focusin', (e) => {
  used(e.target);
});
document.addEventListener(
  'click',
  (e) => {
    used(e.target);
  },
  true,
);
document.addEventListener('click', (e) => {
  if (!(e.target instanceof Element)) return;
  const t = e.target;
  const c = t.closest<HTMLElement>('[data-copy]');
  if (c) {
    void copy(c.dataset['copy'] ?? '', c);
    return;
  }
  const fx = t.closest<HTMLElement>('[data-fix]');
  if (fx) {
    void runFix(fx.dataset['fix'] ?? '');
    return;
  }
  const fc = t.closest<HTMLElement>('[data-fixcheck]');
  if (fc) {
    const id = fc.dataset['fixcheck'] ?? '';
    FIX.dismissed.delete(id);
    openFix(id);
    return;
  }
  if (t.closest('#fixclose')) {
    closeFix();
    return;
  }
  if (t.closest('#relink')) {
    closeFix();
    const i = maybe('link');
    if (i instanceof HTMLInputElement) {
      i.focus();
      i.select();
    }
    return;
  }
  const dc = t.closest<HTMLElement>('[data-decide]');
  if (dc) {
    const decision = dc.dataset['decide'];
    void act(
      () => api('/api/setupCloudDevice', { id: dc.dataset['id'], decision, digits: dc.dataset['digits'] ?? '' }),
      dc,
    );
    return;
  }
  const d = t.closest<HTMLElement>('[data-diag]');
  if (d) {
    void copyDiagnostics(d);
    return;
  }
  if (t.closest('[data-showchecks]')) {
    const det = document.querySelector<HTMLDetailsElement>('#checks details');
    if (det) {
      det.open = true;
      det.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
});
$('copyclose').onclick = () => {
  $dialog('copybox').close();
};
document.addEventListener('keydown', (e) => {
  const control = e.target instanceof Element ? e.target.closest(CONTROLS) : null;
  const answer = returnAnswer({
    key: e.key,
    composing: e.isComposing,
    prevented: e.defaultPrevented,
    repeat: e.repeat,
    modified: e.altKey || e.ctrlKey || e.metaKey || e.shiftKey,
    screen: SHOWN,
    done: state?.done !== false,
    busy: BUSY !== '' || moving(),
    dialog: $dialog('fixbox').open || $dialog('copybox').open,
    control: control ? (control.id === 'finish' ? 'finish' : 'other') : 'none',
    untouched: UNTOUCHED,
    shownFor: performance.now() - READY_AT,
  });
  if (answer === 'pass') return;
  e.preventDefault();
  if (answer === 'open') void finishFirst();
});

void (async function load() {
  try {
    state = await api('/api/setup');
    render();
  } catch (error) {
    $('checks').innerHTML = '';
    CHECKS_DRAWN = '';
    document.querySelector('.app')?.classList.remove('loading');
    $('view').innerHTML = `<h2>The panel server is not answering</h2>
      <p class="lead">This page needs the Thoth server on this computer.</p>
      ${errBox(errMsg(error), 'No answer from the server')}
      <h3>Start it</h3><p>Open a terminal and run:</p>${cmdBlock('thoth web')}<p class="muted">Then reload this page.</p>
      <div class="nav"><span></span><button class="btn primary" id="reload">Reload</button></div>`;
    $('reload').addEventListener('click', () => {
      location.reload();
    });
  }
})();

function polled(get: () => Promise<Setup>, apply: (s: Setup) => void): void {
  if (FROZEN) return;
  const at = ACTS;
  get()
    .then((s) => {
      if (at === ACTS && BUSY === '') apply(s);
    })
    .catch(() => {});
}
let CHECKS = 0;
function checkJoinNow(tick: number): void {
  if (!state?.asking || document.hidden || BUSY !== '') return;
  const path = checkPath(state.asking.since ?? 0, Date.now(), tick);
  if (path === '') return;
  polled(
    () => (path === '/api/setup' ? api(path) : api(path, {})),
    (s) => {
      if (joinKey(s) === joinKey(S())) return;
      state = s;
      render();
    },
  );
}
setInterval(() => {
  CHECKS++;
  checkJoinNow(CHECKS);
}, 2500);
document.addEventListener('visibilitychange', () => {
  checkJoinNow(0);
});
setInterval(() => {
  if (!state) return;
  polled(
    () => api('/api/setup'),
    (s) => {
      const awake = S().keepOn.check.ok;
      S().checks = s.checks;
      S().keepOn = s.keepOn;
      renderChecks();
      if (!S().done && awake !== s.keepOn.check.ok && firstScreen(S(), CHOOSING) === 'ready') render();
    },
  );
}, 10_000);
const cloudKey = (x: Setup): string => {
  const c = x.cloud;
  if (!c) return '';
  const lists = [c.pending, c.later, c.approved, c.ignored]
    .map((l) => (l ?? []).map((d) => `${d.id}:${n(d.sessions)}:${String(d.online)}`).join(','))
    .join('|');
  return `${lists}${String(c.up)}:${JSON.stringify(c.self?.push ?? {})}:${String(c.self?.pushing)}:${c.recovery ?? ''}:${c.recoveryId ?? ''}`;
};
const devicesKey = (x: Setup): string =>
  x.devices
    .map((d) => `${d.name}:${String(d.connected)}:${String(d.sessions)}:${String(!!d.pairing)}:${String(d.lastSeen)}`)
    .join('|') + cloudKey(x);
setInterval(() => {
  if (!state || ADDING || CHANGING) return;
  if (!state.done && firstScreen(state, CHOOSING) !== 'ready') return;
  polled(
    () => api('/api/setup'),
    (s) => {
      if (document.activeElement?.matches('#view input[type=text]') === true) return;
      if (devicesKey(s) !== devicesKey(S())) {
        state = s;
        render();
      }
    },
  );
}, 3000);
const createKey = (x: Setup): string =>
  `${x.create?.state ?? ''}:${x.create?.note ?? ''}:${x.create?.error ?? ''}:${String(x.brain)}:${x.cloud?.recovery ?? ''}`;
setInterval(() => {
  if (state?.create?.state !== 'waiting' || document.hidden) return;
  polled(
    () => api('/api/setupCreateBrainCheck', { auto: true }),
    (s) => {
      if (createKey(s) === createKey(S())) return;
      state = s;
      render();
    },
  );
}, 4000);
setInterval(() => {
  if (state && !FROZEN && !state.done && firstScreen(state, CHOOSING) === 'ready' && !moving()) void loadOutside();
}, 6000);
setInterval(() => {
  let expired = false;
  for (const el of document.querySelectorAll<HTMLElement>('[data-exp]')) {
    const x = Number(el.dataset['exp']);
    el.textContent = left(x);
    if (x < Date.now()) expired = true;
  }
  if (expired) render();
}, 1000);

interface SetupTestHooks {
  local: () => string;
  dismissFixes: () => void;
  showOutside: (outside: Outside, move: Record<string, Move>) => void;
  show: (patch: Partial<Setup>, key?: { key: string; id: string }) => void;
}
declare global {
  interface Window {
    __thothSetupTest: SetupTestHooks;
  }
}
window.__thothSetupTest = {
  local: () => S().local,
  dismissFixes: () => {
    for (const x of allFixable()) FIX.dismissed.add(x.id ?? '');
    closeFix();
  },
  showOutside: (outside, move) => {
    O = outside;
    FROZEN = true;
    Object.assign(MOVE, move);
    renderOutside();
  },
  show: (patch, key) => {
    state = { ...S(), ...patch };
    FROZEN = true;
    if (key) RKEY = key;
    render();
  },
};

export {};
