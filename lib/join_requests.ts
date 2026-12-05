import type { CloudLists } from './devices.ts';

export interface JoinRequest {
  id: string;
  name: string;
  os: string;
  host: string;
  title: string;
  system: string;
  asked: number;
  digits: string;
  detail?: string;
  notice?: string;
}

export const WHERE =
  'In Thoth on any of your other computers: the join request at the top of the sidebar, or the setup page (Settings > Change the brain…).';

const OS: Record<string, string> = {
  macos: 'macOS',
  darwin: 'macOS',
  windows: 'Windows',
  win32: 'Windows',
  'windows-wsl': 'Windows (WSL)',
  linux: 'Linux',
};
export const osLabel = (os: string): string => OS[os.toLowerCase()] ?? (os || 'Unknown system');

export const title = (name: string): string => `${name} wants to join`;

export function fromLists(lists: CloudLists | null): JoinRequest[] {
  return (lists?.pending ?? [])
    .filter((d) => d.joined && !d.self)
    .map((d) => ({
      id: d.id,
      name: d.name,
      os: d.os,
      host: d.host,
      title: title(d.name),
      system: osLabel(d.os),
      asked: d.asked,
      digits: spaced(d.digits),
    }))
    .map((r) => ({ ...r, detail: detail(r), notice: noticeBody(r) }));
}

export const key = (list: JoinRequest[]): string =>
  list
    .map((r) => `${r.id}\u0000${r.name}\u0000${r.os}\u0000${r.digits}`)
    .toSorted()
    .join('\u0001');

export const SEEN_MAX = 100;

export function toNotify(list: JoinRequest[], seen: readonly string[]): { notify: JoinRequest[]; seen: string[] } {
  const was = new Set(seen);
  const notify = list.filter((r) => !was.has(r.id));
  return { notify, seen: [...seen, ...notify.map((r) => r.id)].slice(-SEEN_MAX) };
}

export class Notices {
  private seen: string[];
  private readonly save: (seen: string[]) => void;
  constructor(seen: string[], save: (seen: string[]) => void) {
    this.seen = seen;
    this.save = save;
  }
  take(list: JoinRequest[], listening: boolean): JoinRequest[] {
    if (!listening) return [];
    const r = toNotify(list, this.seen);
    if (r.notify.length > 0) {
      this.seen = r.seen;
      this.save(r.seen);
    }
    return r.notify;
  }
}

export class Gen {
  private n = 0;
  now(): number {
    return this.n;
  }
  bump(): void {
    this.n++;
  }
  fresh(at: number): boolean {
    return at === this.n;
  }
}

const two = (n: number): string => String(n).padStart(2, '0');
export function noticeBody(r: JoinRequest): string {
  return `${detail(r)}.${r.digits ? ` Digits ${r.digits}. ${CONFIRM}` : ''}`;
}

export function detail(r: JoinRequest): string {
  const host = r.host && r.host !== r.name ? ` · ${r.host}` : '';
  const d = new Date(r.asked);
  const at = r.asked > 0 ? `, asked at ${two(d.getHours())}:${two(d.getMinutes())}` : '';
  return `${r.system}${host}${at}`;
}

export const CONFIRM = 'Approve only if this computer shows the same digits.';

export const spaced = (digits: unknown): string =>
  typeof digits === 'string' && /^\d{6}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3)}` : '';

export function laterWake(later: Record<string, number>, now = Date.now()): number | null {
  const left = Object.values(later)
    .map((until) => until - now)
    .filter((ms) => ms > 0);
  return left.length > 0 ? Math.min(...left) : null;
}
