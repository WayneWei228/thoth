export interface HelperSession {
  device?: string | undefined;
  offline?: boolean | undefined;
  state: string;
  running: boolean;
  folder: string;
}

export const isPending = (s: { state: string }): boolean => s.state === 'preparing' || s.state === 'failed';

export const isRemote = (s: { device?: string | undefined }): boolean => (s.device ?? '') !== '';
export const isOffline = (s: { offline?: boolean | undefined }): boolean => s.offline === true;

export function helperOf(win: string): string {
  return /^r:([a-z\d][a-z\d-]{0,30}):/.exec(win)?.[1] ?? '';
}

export interface DetailView {
  modes: DetailMode[];
  shown: DetailMode;
  chatOnly: boolean;
  localOnly: boolean;
  close: boolean;
  rename: boolean;
  start: boolean;
  stop: boolean;
  composer: boolean;
  choices: boolean;
}
export type DetailMode = 'chat' | 'terminal' | 'changes';
const MODES: readonly DetailMode[] = ['chat', 'terminal', 'changes'];
export const asMode = (v: string | null | undefined): DetailMode => MODES.find((m) => m === v) ?? 'chat';
export const changesAction = (loaded: string | null, want: string): 'load' | 'reload' =>
  loaded === want ? 'reload' : 'load';
export interface PeerLink {
  transport?: string | undefined;
}
export function viewModes(s: HelperSession, peer: PeerLink | undefined): DetailMode[] {
  if (!isRemote(s)) return [...MODES];
  if (isOffline(s) || isPending(s) || peer?.transport !== 'ws') return ['chat'];
  return [...MODES];
}
export function detailView(s: HelperSession, mode: DetailMode, peer?: PeerLink): DetailView {
  const remote = isRemote(s),
    off = isOffline(s),
    pending = isPending(s);
  const modes = viewModes(s, peer);
  const shown = modes.includes(mode) ? mode : 'chat';
  const chat = shown === 'chat';
  return {
    modes,
    shown,
    chatOnly: modes.length === 1,
    localOnly: !remote,
    close: !off || pending,
    rename: !pending,
    start: !s.running && !off && !pending,
    stop: s.state === 'working' && !off,
    composer: chat && s.running && !off,
    choices: chat && !off,
  };
}

export function placeText(s: HelperSession, short: (p: string) => string): string {
  if (!isRemote(s)) return short(s.folder);
  return s.folder ? `on ${s.device ?? ''}  ·  ${s.folder}` : `on ${s.device ?? ''}`;
}

export const offlineNotice = (device: string): string =>
  `${device} does not answer now (asleep, off, or no network). This is the last state it sent. Thoth connects again by itself.`;

export const needsYou = (s: HelperSession): boolean => s.state === 'needs' && !isOffline(s);
export const mayNotify = (s: HelperSession): boolean => !isOffline(s);

export const groupKey = (s: HelperSession): string => (isRemote(s) ? `${s.device ?? ''}\u0000` : '') + s.folder;

export function sectionPlace(folder: string, items: HelperSession[], short: (p: string) => string): string {
  const device = items[0]?.device ?? '';
  if (device === '') return short(folder);
  const off = items.every((s) => isOffline(s));
  return `on ${device}${off ? ' · offline' : ''}  ·  ${folder}`;
}

export const rowTip = (s: HelperSession, short: (p: string) => string): string =>
  isRemote(s) ? `${s.device ?? ''}: ${s.folder}` : short(s.folder);

export function sentFileToast(win: string): string | null {
  const device = helperOf(win);
  return device ? `This file is on ${device}` : null;
}

export function pendingNotice(s: { state: string; device?: string | undefined; last?: string | undefined }): string {
  const where = s.device !== undefined && s.device !== '' ? s.device : 'the other computer';
  if (s.state === 'preparing')
    return `Thoth is copying this project to ${where} (a new worktree, a clone, or a copy of this folder). The session starts there by itself and shows here. Close it to cancel.`;
  if (s.state === 'failed')
    return `The session did not start on ${where}: ${s.last ?? ''}\nClose it to remove this row.`;
  return '';
}

export const pendingMenuLabel = (state: string): string => (state === 'preparing' ? 'Cancel' : 'Remove');

export function computerOptions(
  here: string,
  peers: readonly { device: string; online: boolean }[],
): { value: string; label: string; disabled: boolean }[] {
  return [
    { value: '', label: here, disabled: false },
    ...peers.map((p) => ({
      value: p.device,
      label: p.online ? p.device : `${p.device} (offline)`,
      disabled: !p.online,
    })),
  ];
}

export const sidebarLocalTitle = (computer: string): string =>
  computer === '' ? 'This computer' : `${computer} · This computer`;

export const helperHistoryText = (device: string): string =>
  `A new conversation starts on ${device}, in a copy of this project.`;

export function newBody(
  folder: string,
  sid: string,
  agent: string,
  device: string,
  requestId: string,
): Record<string, string> {
  const body: Record<string, string> = { folder, sid, agent };
  if (device !== '' && sid === '') {
    body['device'] = device;
    body['requestId'] = requestId;
  }
  return body;
}

export function preparedSession(
  list: readonly { id: string; preparedAs?: string | undefined }[],
  open: string,
): string | null {
  if (list.some((s) => s.id === open)) return null;
  return list.find((s) => s.preparedAs === open)?.id ?? null;
}
