export interface Asking {
  hub: string;
  device: string;
  digits: string;
  since?: number;
}

export type Esc = (t: string | number | null | undefined) => string;

export interface JoinBox {
  asking: Asking | null | undefined;
  notice: string;
  icon: string;
  esc: Esc;
}

export const JOIN_LABEL = 'Join a brain you already have';

const JOIN_HELP =
  'Paste the brain address (like https://brain.example.com) or the whole command from Add Computer on one of your computers. The brain asks your other computers to approve this one. For the very first computer, paste the first-device link from your server instead.';

export function hostOf(hub: string): string {
  try {
    return new URL(hub).host;
  } catch {
    return hub;
  }
}

export const spacedDigits = (digits: string): boolean => /^\d{3} \d{3}$/.test(digits);

export function askingNoteHtml(a: Asking | null | undefined, icon: string, esc: Esc): string {
  if (!a) return '';
  const digits = spacedDigits(a.digits)
    ? `<div class="digits" data-testid="asking.digits">${esc(a.digits)}</div><p>Approve it on one of your other computers only if it shows the same digits.</p>`
    : '<p>Approve it on one of your other computers.</p>';
  return `<div class="note asking-self" style="margin-bottom:12px">${icon}<div><p class="t">This computer asked ${esc(hostOf(a.hub))} to let ${esc(a.device)} join</p>${digits}</div></div>`;
}

function joinBoxWaiting(a: Asking, b: JoinBox): string {
  return `<div class="linkbox" id="joinbox"><p class="small" role="status" style="margin:0"><span class="spin"></span>Waiting for one of your computers to approve ${b.esc(a.device)} at <b>${b.esc(hostOf(a.hub))}</b>. This computer joins by itself as soon as it is approved.</p>
      <div class="row" style="gap:8px;margin-top:8px"><button class="btn small" id="joincheck">Check Now</button><button class="btn small ghost" id="joincancel">Cancel the request</button></div></div>`;
}

export function joinBoxHtml(b: JoinBox): string {
  if (b.asking) return joinBoxWaiting(b.asking, b);
  const notice =
    b.notice === ''
      ? ''
      : `<div class="note warn" role="alert" style="margin-top:8px">${b.icon}<div><p>${b.esc(b.notice)}</p></div></div>`;
  return `<div class="linkbox" id="joinbox"><label for="joinaddr">${JOIN_LABEL}</label>
      <div class="row"><input type="text" id="joinaddr" placeholder="https://brain.example.com" autocomplete="off" spellcheck="false" aria-describedby="joinhelp"><button class="btn primary" id="joinbrain">Join</button></div>
      <p class="small muted" id="joinhelp" style="margin:8px 0 0">${JOIN_HELP}</p>${notice}</div>`;
}

export function joinKey(s: {
  asking?: Asking | null;
  cloud?: { host?: string } | null;
  joinNotice?: string;
  brain?: string | null;
}): string {
  return JSON.stringify([s.asking ?? null, s.cloud?.host ?? '', s.joinNotice ?? '', s.brain ?? '']);
}

export const FAST_CHECK_MS = 10 * 60_000;
export const SLOW_EVERY = 4;

export function checkPath(askedAt: number, now: number, tick: number): '/api/setupJoinCheck' | '/api/setup' | '' {
  if (now - askedAt < FAST_CHECK_MS) return '/api/setupJoinCheck';
  return tick % SLOW_EVERY === 0 ? '/api/setup' : '';
}

export interface Fixable {
  id?: string;
  optional?: boolean;
  perm?: boolean;
}

export function autoFixable<T extends Fixable>(
  list: readonly T[],
  o: { done: boolean; dismissed: ReadonlySet<string> },
): T | undefined {
  if (!o.done) return undefined;
  return list.find((x) => !o.dismissed.has(x.id ?? '') && x.perm !== true && x.optional !== true);
}

export interface ReturnKey {
  key: string;
  composing: boolean;
  prevented: boolean;
  repeat: boolean;
  modified: boolean;
  screen: FirstScreen | '';
  done: boolean;
  busy: boolean;
  dialog: boolean;
  control: 'none' | 'finish' | 'other';
  untouched: boolean;
  shownFor: number;
}

export const READY_SETTLE_MS = 500;

export function returnAnswer(k: ReturnKey): 'open' | 'swallow' | 'pass' {
  if (k.key !== 'Enter' || k.composing || k.prevented || k.modified) return 'pass';
  if (k.done || k.screen !== 'ready' || k.dialog || k.control === 'other') return 'pass';
  const settled = !k.busy && !k.repeat && k.shownFor >= READY_SETTLE_MS;
  if (k.control === 'finish') return settled ? 'open' : 'swallow';
  return settled && k.untouched ? 'open' : 'pass';
}

export const MOVE_LOCK_MS = 30_000;

export function moveRuns(moves: readonly ({ state: string; since?: number } | undefined)[], now: number): boolean {
  return moves.some((m) => m?.state === 'moving' && now - (m.since ?? 0) < MOVE_LOCK_MS);
}

export function sameControl(marks: readonly string[], mark: string): number {
  const first = marks.indexOf(mark);
  return first !== -1 && !marks.includes(mark, first + 1) ? first : -1;
}

export interface Problem {
  title?: string;
  error?: string;
  steps?: string[];
}

export interface Kit {
  esc: Esc;
  glyph: (kind: string) => string;
  osName: (os: string) => string;
  warn: string;
  bad: string;
}

export type FirstScreen = 'start' | 'waiting' | 'install' | 'ready';

export interface FirstState {
  brain?: string | null;
  asking?: Asking | null;
  create?: { state?: string } | null;
}

export function firstScreen(s: FirstState, choosing: boolean): FirstScreen {
  if (s.asking) return 'waiting';
  const c = s.create?.state;
  if (c === 'waiting' || c === 'refused') return 'install';
  return (s.brain ?? '') !== '' && !choosing ? 'ready' : 'start';
}

const SPIN = '<span class="spin"></span>';
const CHEV =
  '<svg class="go" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const LINK_GLYPH =
  '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>';
const PLUS_GLYPH =
  '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 8v8M8 12h8"/></svg>';
const DONE_MARK =
  '<div class="donemark" aria-hidden="true"><svg width="28" height="28" viewBox="0 0 28 28"><path d="M7 14.5l5 5 9.5-10.5" pathLength="1" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></div>';

export function problemHtml(p: Problem | null, fallback: string, k: Kit): string {
  if (!p) return '';
  const steps = p.steps ?? [];
  const list = steps.length > 0 ? `<ol class="psteps">${steps.map((t) => `<li>${k.esc(t)}</li>`).join('')}</ol>` : '';
  return `<div class="note bad" role="alert">${k.bad}<div><p class="t">${k.esc((p.title ?? '') || fallback)}</p><p>${k.esc(p.error ?? '')}</p>${list}</div></div>`;
}

export type Busy = '' | 'join' | 'local' | 'server';

export interface StartView {
  local: string;
  os: string;
  left: string;
  brain: string;
  address: string;
  busy: Busy;
  server: boolean;
  joinProblem: Problem | null;
  createProblem: Problem | null;
  notice: string;
}

function joinCard(v: StartView, k: Kit): string {
  const off = v.busy === '' ? '' : ' disabled';
  const sub =
    v.left === ''
      ? 'You already use Thoth on another computer.'
      : `This computer left ${v.left}. Join it again, or join another brain.`;
  const notice =
    v.notice === '' ? '' : `<div class="note warn" role="alert">${k.warn}<div><p>${k.esc(v.notice)}</p></div></div>`;
  return `<section class="fcard" id="joincard">
      <div class="fcard-h"><span class="ico on">${LINK_GLYPH}</span><div class="grow"><h3>Join my brain</h3><p>${k.esc(sub)}</p></div></div>
      <div class="field"><input type="text" id="joinaddr" value="${k.esc(v.address)}" placeholder="https://brain.example.com" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Brain address" aria-describedby="joinhelp"${off}><button class="btn primary big" id="joinbrain"${off}>${v.busy === 'join' ? `${SPIN}Asking…` : 'Join'}</button></div>
      <p class="small muted" id="joinhelp">Find the address in Thoth on a computer that is in your brain: Setup, then Copy Address. The command from Add Computer also works here.</p>
      <div class="err" id="joinerr">${problemHtml(v.joinProblem, 'Could not join', k)}${notice}</div>
    </section>`;
}

function createCard(v: StartView, k: Kit): string {
  const off = v.busy === '' ? '' : ' disabled';
  const mine = v.brain !== '' && v.brain === v.local;
  return `<section class="fcard" id="createcard">
      <div class="fcard-h"><span class="ico on">${PLUS_GLYPH}</span><div class="grow"><h3>Create a new brain</h3><p>This is your first computer with Thoth.</p></div></div>
      <div class="opts">
        <button class="optbtn" id="uselocal"${off}><span class="ico on">${k.glyph(v.os)}</span>
          <span class="grow"><span class="dname">On this computer${mine ? ' <span class="pill ok">Your brain now</span>' : ''}</span><span class="dmeta">Ready now. ${k.esc(v.local)} keeps your sessions. It must stay on to collect the sessions of your other computers.</span></span>${v.busy === 'local' ? SPIN : CHEV}</button>
        <button class="optbtn" id="useserver" aria-expanded="${String(v.server)}" aria-controls="serverform"${off}><span class="ico on">${k.glyph('cloud')}</span>
          <span class="grow"><span class="dname">On my own server</span><span class="dmeta">Always on. Your computers reach it from any network. It needs a fresh Ubuntu 24.04 server.</span></span>${CHEV}</button>
        <div class="serverform" id="serverform"${v.server ? '' : ' hidden'}>
          <div class="field"><input type="text" id="brainaddr" placeholder="203.0.113.7 or brain.example.com" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Server IP address or domain" aria-describedby="addrhelp"${off}><button class="btn primary big" id="createbrain"${off}>${v.busy === 'server' ? `${SPIN}Checking…` : 'Create cloud brain'}</button></div>
          <p class="small muted" id="addrhelp">Type the public IP address or the domain of the server. Its ports 22, 80 and 443 must be open. Thoth shows one command to paste on it; this computer then joins by itself. Is the brain already installed there? Paste its first-device link in Join my brain.</p>
        </div>
      </div>
      <div class="err" id="createerr">${problemHtml(v.createProblem, 'That did not work', k)}</div>
    </section>`;
}

export function startHtml(v: StartView, k: Kit): string {
  const keep =
    v.brain === ''
      ? ''
      : `<p class="keepline">Your brain is now <b>${k.esc(v.brain === v.local ? 'this computer' : v.brain)}</b>. <button class="linkbtn" id="keepbrain">Keep it</button></p>`;
  return `<div class="hero"><img class="mark" src="/logo.svg" alt=""><h2>Welcome to Thoth</h2>
      <p class="lead">Your brain keeps the coding sessions of all your computers in one place. Join your brain, or create one for <b>${k.esc(v.local)}</b>.</p>${keep}</div>
    ${joinCard(v, k)}${createCard(v, k)}`;
}

export function waitingHtml(a: Asking, busy: boolean, k: Kit): string {
  const digits = spacedDigits(a.digits);
  const second = digits
    ? 'Check that it shows the same digits. Then choose <b>Approve</b>.'
    : 'Choose <b>Approve</b> there.';
  return `<div class="hero"><h2>Approve this computer</h2><p class="lead">${k.esc(a.device)} asked <b>${k.esc(hostOf(a.hub))}</b> to join.</p></div>
    <section class="fcard" id="waitcard">
      ${digits ? `<p class="kicker center">Confirmation digits</p><div class="bigdigits" data-testid="asking.digits">${k.esc(a.digits)}</div>` : ''}
      <ol class="how2"><li>Open Thoth on a computer that is in your brain. The top of its sidebar shows that a computer <b>wants to join</b>.</li><li>${second}</li></ol>
      <p class="waitline" role="status">${SPIN}Waiting for approval. This page continues by itself.</p>
      <div class="row center"><button class="btn" id="joincheck"${busy ? ' disabled' : ''}>Check Now</button><button class="btn ghost" id="joincancel"${busy ? ' disabled' : ''}>Cancel the request</button></div>
      <div class="err" id="waiterr"></div>
    </section>`;
}

export type Presence = 'self' | 'online' | 'offline' | 'unknown';

export interface Computer {
  name: string;
  os: string;
  presence: Presence;
}

export interface ReadyView {
  kind: 'cloud' | 'local' | 'other';
  local: string;
  brain: string;
  host: string;
  computers: Computer[];
  down: string;
  busy: boolean;
  held: boolean;
  problem: string;
  above: string;
  below: string;
}

export const SHOWN_COMPUTERS = 8;

const PRESENCE_PILL: Record<Presence, string> = {
  self: '<span class="pill ok">This computer</span>',
  online: '<span class="pill ok"><span class="d"></span>Online</span>',
  offline: '<span class="pill">Offline</span>',
  unknown: '',
};

function computersHtml(list: readonly Computer[], k: Kit): string {
  if (list.length === 0) return '';
  const mine = list.filter((d) => d.presence === 'self');
  const shown = [...mine, ...list.filter((d) => d.presence !== 'self')].slice(0, SHOWN_COMPUTERS);
  const rest = list.length - shown.length;
  const rows = shown
    .map(
      (
        d,
      ) => `<div class="item"><div class="ico ${d.presence === 'offline' || d.presence === 'unknown' ? '' : 'on'}">${k.glyph(d.os)}</div>
        <div class="grow"><div class="dname">${k.esc(d.name)}</div><div class="dmeta">${k.esc(k.osName(d.os))}</div></div>${PRESENCE_PILL[d.presence]}</div>`,
    )
    .join('');
  const more = rest > 0 ? `<div class="item"><span class="small muted">and ${String(rest)} more</span></div>` : '';
  return `<h3>Your computers</h3><div class="list" id="computers">${rows}${more}</div>`;
}

function readyHead(v: ReadyView, k: Kit): string {
  const local = k.esc(v.local);
  if (v.kind === 'cloud') {
    const n = v.computers.length;
    let lead = `Your brain at <b>${k.esc(v.host)}</b> has ${String(n)} computers.`;
    if (v.down !== '')
      lead = `This computer joined <b>${k.esc(v.host)}</b>. The brain does not answer now: ${k.esc(v.down)}`;
    else if (n <= 1) lead = `Your brain is at <b>${k.esc(v.host)}</b>. This is its first computer.`;
    return `<h2>${local} is in your brain</h2><p class="lead">${lead}</p>`;
  }
  if (v.kind === 'local')
    return `<h2>${local} is your brain</h2><p class="lead">Your sessions stay on this computer. To add another computer, open All Devices in Thoth and choose Add Computer.</p>`;
  return `<h2>Your brain is ${k.esc(v.brain)}</h2><p class="lead">It collects the sessions of your computers, so it must stay switched on.</p>`;
}

export function readyHtml(v: ReadyView, k: Kit): string {
  const problem =
    v.problem === ''
      ? ''
      : `<div class="note bad" role="alert">${k.bad}<div><p class="t">That did not work</p><p>${k.esc(v.problem)}</p></div></div>`;
  const choose = v.kind === 'cloud' ? '' : '<button class="linkbtn" id="choose">Choose another brain</button>';
  return `<div class="hero">${DONE_MARK}${readyHead(v, k)}</div>
    ${v.above}
    <div class="err" id="err">${problem}</div>
    <div class="finishrow"><button class="btn primary big" id="finish"${v.busy || v.held ? ' disabled' : ''}>${v.busy ? `${SPIN}Opening…` : 'Open Thoth'}</button>${choose}</div>
    ${v.kind === 'cloud' ? computersHtml(v.computers, k) : ''}${v.below}`;
}
