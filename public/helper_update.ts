export interface PeerInfo {
  device: string;
  online: boolean;
  update?: string;
  error?: string;
  progress?: string;
  commit?: string;
  transport?: string;
  tidy?: boolean;
}

export function peerNote(p: PeerInfo): string | null {
  if (p.update === 'updating') {
    const step = p.progress ?? '';
    if (step === '') return 'updating…';
    return p.online || step.endsWith('…') ? step : `offline · ${step}`;
  }
  const parts = p.online ? [] : ['offline'];
  if (p.update === 'needed') parts.push('update needed');
  else if (p.update === 'failed') parts.push('update failed');
  return parts.length > 0 ? parts.join(' · ') : null;
}

export const canUpdate = (p: PeerInfo | undefined): boolean => p?.update === 'needed' || p?.update === 'failed';

export const headerTone = (p: PeerInfo | undefined): '' | 'failed' | 'needed' =>
  p?.update === 'failed' ? 'failed' : p?.update === 'needed' ? 'needed' : '';

export const showsUpdateButton = (p: PeerInfo | undefined): boolean => canUpdate(p);

export function updateAllCount(peers: readonly PeerInfo[]): number {
  const n = peers.filter((p) => canUpdate(p)).length;
  return n >= 2 ? n : 0;
}

export function rightSide(p: PeerInfo | undefined): '' | 'Update' | 'Retry' | 'spinner' {
  if (showsUpdateButton(p)) return p?.update === 'failed' ? 'Retry' : 'Update';
  return p?.update === 'updating' ? 'spinner' : '';
}

export function headerTitle(p: PeerInfo): string {
  if (!canUpdate(p)) return '';
  const why = p.error !== undefined && p.error !== '' ? `${p.error}\n` : '';
  return (
    why +
    (p.online
      ? 'This computer runs an older Thoth than the computer you use now.'
      : 'Offline: Update sends it when it is back.')
  );
}

interface SessionLike {
  id: string;
  state: string;
  device?: string;
  offline?: boolean;
}
export interface DeviceGroup<S extends SessionLike> {
  device: string;
  offline: boolean;
  peer: PeerInfo | undefined;
  sessions: S[];
}

const RANK: Record<string, number> = {
  needs: 0,
  failed: 0,
  working: 1,
  preparing: 1,
  idle: 2,
  elsewhere: 3,
  stopped: 4,
};
const rank = (state: string): number => RANK[state] ?? 2;
const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function deviceGroups<S extends SessionLike>(
  peers: PeerInfo[],
  sessions: S[],
  orderKey: (id: string) => number,
): DeviceGroup<S>[] {
  const devices = peers.map((p) => p.device);
  for (const s of sessions)
    if (s.device !== undefined && s.device !== '' && !devices.includes(s.device)) devices.push(s.device);
  return devices.toSorted(byCode).map((device) => {
    const items = sessions
      .filter((s) => s.device === device)
      .toSorted((a, b) => rank(a.state) - rank(b.state) || orderKey(b.id) - orderKey(a.id) || byCode(a.id, b.id));
    const peer = peers.find((p) => p.device === device);
    return { device, offline: peer ? !peer.online : items.every((s) => s.offline === true), peer, sessions: items };
  });
}

export function deviceDot(offline: boolean): { state: 'idle' | 'stopped'; label: 'Online' | 'Offline' } {
  return offline ? { state: 'stopped', label: 'Offline' } : { state: 'idle', label: 'Online' };
}

export function newUpdateId(): string {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function deviceHeader<S extends SessionLike>(
  g: DeviceGroup<S>,
  iconSvg: string,
  on: { menu: (x: number, y: number) => void; update: () => void },
  buttons: HTMLButtonElement[] = [],
): HTMLDivElement {
  const h = document.createElement('div');
  const note = g.peer ? peerNote(g.peer) : g.offline ? 'offline' : null;
  const tone = headerTone(g.peer);
  const right = rightSide(g.peer);
  h.className =
    'side-h side-dev' + (g.offline ? ' off' : '') + (tone ? ` ${tone}` : '') + (right === '' ? '' : ' has-right');
  h.dataset['testid'] = `sidebar.device.${g.device}`;
  h.innerHTML = iconSvg;
  const t = document.createElement('span');
  t.className = 'dn';
  t.textContent = note === null ? g.device : `${g.device} · ${note}`;
  t.setAttribute('role', 'heading');
  t.setAttribute('aria-level', '3');
  t.setAttribute('aria-label', note === null ? g.device : `${g.device}, ${note}`);
  if (g.peer) t.title = headerTitle(g.peer);
  const status = deviceDot(g.offline);
  const dot = document.createElement('span');
  dot.className = `dot dev-dot ${status.state}`;
  dot.title = status.label;
  dot.dataset['testid'] = `sidebar.device.${g.device}.status`;
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', status.label);
  const acts = document.createElement('span');
  acts.className = 'side-h-acts';
  acts.append(...buttons);
  h.append(t, dot, acts);
  if (right === 'spinner') {
    const sp = document.createElement('span');
    sp.className = 'dev-spin';
    sp.dataset['testid'] = `sidebar.device.${g.device}.updating`;
    sp.setAttribute('aria-label', 'Updating');
    acts.append(sp);
  } else if (right !== '') {
    const b = document.createElement('button');
    b.className = 'dev-update' + (right === 'Retry' ? ' retry' : '');
    b.textContent = right;
    b.title = `Send this computer's Thoth to ${g.device}: it installs it and restarts; its sessions keep running`;
    b.dataset['testid'] = `sidebar.device.${g.device}.updateButton`;
    b.addEventListener('click', () => {
      b.disabled = true;
      on.update();
    });
    acts.append(b);
  }
  h.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    on.menu(e.clientX, e.clientY);
  });
  return h;
}
