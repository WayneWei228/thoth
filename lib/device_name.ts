import * as Devices from './devices.ts';
import * as Setup from './setup.ts';

export interface NameSources {
  brain: string;
  file: string;
  env: string;
  setup: string;
  host: string;
}

export const MAX_NAME = 60;
const isControl = (c: string): boolean => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127;
const points = (s: string): string[] => Array.from(s);
const clean = (s: string): string =>
  points(
    points(s)
      .filter((c) => !isControl(c))
      .join('')
      .trim(),
  )
    .slice(0, MAX_NAME)
    .join('');

export function validBrainName(name: string, deviceToken: boolean): boolean {
  if (deviceToken) return /^[a-z\d][a-z\d-]{0,30}$/.test(name);
  return name.length > 0 && name.length <= MAX_NAME && !points(name).some(isControl) && name.trim() === name;
}

export function computerName(s: NameSources): string {
  for (const n of [s.brain, s.file, s.env, s.setup, s.host]) if (clean(n) !== '') return clean(n);
  return 'computer';
}

export function withBrainName<T extends Record<string, unknown>>(conf: T | null, brain: string): T | null {
  const n = clean(brain);
  if (!conf || n === '' || conf['device'] === n) return null;
  return { ...conf, device: n };
}

export const SETUP_NAME = /^[a-z\d][a-z\d-]{0,30}$/;

export function setupWithName<S extends { devices: { name: string; self?: boolean }[]; brain?: unknown }>(
  s: S,
  brain: string,
): S | null {
  const n = clean(brain);
  const self = s.devices.find((d) => d.self === true);
  if (!SETUP_NAME.test(n) || !self || self.name === n) return null;
  return {
    ...s,
    devices: s.devices.map((d) => (d === self ? { ...d, name: n } : d)),
    ...(s.brain === self.name ? { brain: n } : {}),
  };
}

export function nameAt(home: string, env: NodeJS.ProcessEnv = process.env, brain = ''): string {
  const id = Devices.identityAt(home, Devices.agentFile(env));
  const self = Setup.load(home).devices.find((d) => d.self === true);
  const file = id?.conf['device'];
  return computerName({
    brain,
    file: typeof file === 'string' ? file : '',
    env: env['CC_PANEL_COMPUTER_NAME'] ?? '',
    setup: self?.name ?? '',
    host: Setup.hostName(),
  });
}
