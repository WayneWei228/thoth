export type Page = { name: 'home' | 'sessions' | 'devices' | 'settings' | 'setup' } | { name: 'session'; id: string };
export const PAGES = ['home', 'sessions', 'devices', 'settings', 'setup'] as const;
export const HASH_RE = /^#\/(home|sessions|devices|settings|setup|session\/(.+))$/;

export const isPage = (p: string | undefined): p is (typeof PAGES)[number] => PAGES.some((x) => x === p);

export function hashFor(p: Page): string {
  return p.name === 'session' ? '#/session/' + encodeURIComponent(p.id).replaceAll('%40', '@') : `#/${p.name}`;
}

export function parseHash(hash: string): Page {
  const m = HASH_RE.exec(hash);
  if (!m) return { name: 'home' };
  if (m[2] !== undefined) {
    try {
      return { name: 'session', id: decodeURIComponent(m[2]) };
    } catch {
      return { name: 'home' };
    }
  }
  return isPage(m[1]) ? { name: m[1] } : { name: 'home' };
}

export const canChooseFolder = (platform: string): boolean =>
  platform === '' || platform === 'darwin' || platform === 'win32';
export const revealLabel = (platform: string): string => (platform === 'win32' ? 'Show in Explorer' : 'Show in Finder');

const STATES = new Set(['needs', 'working', 'starting', 'idle', 'stopped', 'elsewhere']);
const LOOKS: Record<string, string> = { preparing: 'working', failed: 'needs' };
export const stateClass = (state: string): string => LOOKS[state] ?? (STATES.has(state) ? state : 'idle');

export interface FetchInfo {
  id: string;
  state: string;
  step: string;
  error: string;
  branch: string;
  commit: string;
  repo: string;
  dirty: number;
}

export const canFetch = (s: { device?: string; state: string; offline?: boolean; fetchable?: boolean }): boolean =>
  (s.device ?? '') !== '' &&
  s.fetchable === true &&
  s.state !== 'preparing' &&
  s.state !== 'failed' &&
  s.offline !== true;

export function fetchText(f: FetchInfo, device: string): string {
  if (f.state === 'fetching') return `Fetching the result from ${device}: ${f.step}…`;
  if (f.state === 'fetched') {
    const left = f.dirty > 0 ? ` ${String(f.dirty)} uncommitted file(s) on ${device} were not fetched.` : '';
    return `${f.step}: ${f.branch} at ${f.commit} in ${f.repo}. Your checkout did not change.${left}`;
  }
  return `Fetch result failed: ${f.error}`;
}
