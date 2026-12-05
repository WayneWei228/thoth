import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface HookCommand {
  type: string;
  command: string;
  timeout: number;
}
export interface HookGroup {
  hooks: HookCommand[];
  [key: string]: unknown;
}
export type Hooks = Record<string, HookGroup[]>;

interface Settings {
  remoteControlAtStartup?: boolean;
  hooks?: Hooks;
  [key: string]: unknown;
}

const shq = (s: string): string => `'${s.replaceAll("'", String.raw`'\''`)}'`;
export const psq = (s: string): string => `'${s.replaceAll("'", "''")}'`;

export function mergeHooks(hooks: Hooks | null | undefined, add: Hooks | null | undefined): Hooks {
  const out: Hooks = { ...hooks };
  for (const [event, groups] of Object.entries(add ?? {})) out[event] = [...(out[event] ?? []), ...groups];
  return out;
}

export interface SettingsOptions {
  remoteOff?: boolean;
  hooks?: Hooks | null;
  statusLine?: { type: 'command'; command: string; padding?: number } | null;
  variant?: string;
}

export function settingsFile(
  base: string,
  home: string,
  { remoteOff = false, hooks = null, statusLine = null, variant = '' }: SettingsOptions = {},
): string {
  let settings: Settings = {};
  if (base) {
    try {
      settings = (JSON.parse(fs.readFileSync(base, 'utf8')) as Settings | null) ?? {};
    } catch {
      settings = {};
    }
  }
  if (remoteOff) settings.remoteControlAtStartup = false;
  if (hooks) settings.hooks = mergeHooks(settings.hooks, hooks);
  if (statusLine) settings['statusLine'] = statusLine;
  fs.mkdirSync(home, { recursive: true });
  const name = remoteOff ? 'claude-test-settings' : 'claude-settings';
  const file = path.join(home, `${name}${/^[\da-f]{1,16}$/.test(variant) ? `-${variant}` : ''}.json`);
  const tmp = `${file}.${String(process.pid)}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, file);
  return file;
}
export const testSettingsFile = (base: string, home: string): string => settingsFile(base, home, { remoteOff: true });

export interface BrainFiles {
  mcp: string;
  settings: string;
}

export function claudeArgs(
  brain: BrainFiles | null | undefined,
  inst: { test?: string; home: string } | null | undefined,
  hooks: Hooks | null = null,
  statusLine: SettingsOptions['statusLine'] = null,
  variant = '',
): string {
  let settings = brain ? brain.settings : '';
  const remoteOff = Boolean(inst?.test);
  if (remoteOff || hooks || statusLine)
    settings = settingsFile(settings, inst?.home ?? '', { remoteOff, hooks, statusLine, variant });
  return (brain ? ` --mcp-config ${shq(brain.mcp)}` : '') + (settings ? ` --settings ${shq(settings)}` : '');
}

export const HOOK_POST = path.join(import.meta.dirname, 'hook_post.ts');
export type HookShell = 'sh' | 'powershell';

export const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Notification',
  'Stop',
  'StopFailure',
  'SessionEnd',
];
export function stateHooks(
  port: number | string,
  events: readonly string[] = HOOK_EVENTS,
  shell: HookShell = 'sh',
): Hooks {
  const out: Hooks = {};
  const p = String(Number(port));
  for (const e of events) {
    const command =
      shell === 'powershell'
        ? `& ${psq(process.execPath)} ${psq(HOOK_POST)} ${e} ${p}`
        : `curl -s -m 1 -o /dev/null -X POST -H 'Content-Type: application/json' -H "X-Pane: $TMUX_PANE" ` +
          `--data-binary @- 'http://127.0.0.1:${p}/api/hook?event=${e}' || true`;
    out[e] = [{ hooks: [{ type: 'command', command, timeout: 3 }] }];
  }
  return out;
}
