import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { BrainFiles } from './claude_args.ts';

export const AGY_HOOK = path.join(import.meta.dirname, 'agy_hook.ts');
export const POST_MS = 1000;
export const BRAIN_MAX_S = 25;
const HOOK_S = BRAIN_MAX_S + 20;
export const ENTRY = 'thoth';
export const NODE_ENV = 'THOTH_AGY_NODE';
export const SCRIPT_ENV = 'THOTH_AGY_HOOK';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const shq = (s: string): string => `'${s.replaceAll("'", String.raw`'\''`)}'`;

export function hookReply(input: unknown, context = ''): Json {
  const name = str(obj(input)['hookEventName']);
  if (name === 'PreInvocation' && context) return { injectSteps: [{ systemMessage: { systemMessage: context } }] };
  return {};
}

export const AGY_EVENTS = ['PreInvocation', 'Stop'] as const;

export function hookCommand(event: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? `if defined ${SCRIPT_ENV} ("%${NODE_ENV}%" "%${SCRIPT_ENV}%" ${event} || echo {}) else (echo {})`
    : `[ -n "$${SCRIPT_ENV}" ] && "$${NODE_ENV}" "$${SCRIPT_ENV}" ${event} 2>/dev/null || echo '{}'`;
}

export function hooksEntry(platform: NodeJS.Platform = process.platform): Json {
  const entry: Json = {};
  for (const event of AGY_EVENTS)
    entry[event] = [{ type: 'command', command: hookCommand(event, platform), timeout: HOOK_S }];
  return entry;
}

const sameEntry = (a: unknown, platform: NodeJS.Platform): boolean =>
  JSON.stringify(a) === JSON.stringify(hooksEntry(platform));

export function mergedHooks(oldText: string | null, platform: NodeJS.Platform = process.platform): string | null {
  let all: Json = {};
  if (oldText !== null && oldText.trim() !== '') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(oldText);
    } catch {
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    all = parsed as Json;
  }
  if (sameEntry(all[ENTRY], platform)) return null;
  return `${JSON.stringify({ ...all, [ENTRY]: hooksEntry(platform) }, null, 2)}\n`;
}

export function installHooks(geminiDir: string, platform: NodeJS.Platform = process.platform): boolean {
  const dir = path.join(geminiDir, 'config');
  const file = path.join(dir, 'hooks.json');
  let old: string | null = null;
  try {
    old = fs.readFileSync(file, 'utf8');
  } catch {}
  const text = mergedHooks(old, platform);
  try {
    if (text !== null) {
      fs.mkdirSync(dir, { recursive: true });
      let target = file;
      let mode = 0o600;
      try {
        target = fs.realpathSync(file);
        mode = fs.statSync(target).mode & 0o777;
      } catch {}
      const tmp = `${target}.${String(process.pid)}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, text, { mode });
      fs.renameSync(tmp, target);
    }
    return sameEntry(obj(JSON.parse(fs.readFileSync(file, 'utf8')))[ENTRY], platform);
  } catch {
    return false;
  }
}

export interface AgyHookContext {
  brain: BrainFiles | null;
  hookPort: number | null;
  hookHost: string;
}

export interface AgyHookIo {
  geminiDir: string;
  install?: (geminiDir: string) => boolean;
  node?: string;
  script?: string;
  platform?: NodeJS.Platform;
}

export function agyHookEnv(c: AgyHookContext, io: AgyHookIo): string[] {
  const platform = io.platform ?? process.platform;
  const env: string[] = [];
  if (c.hookPort !== null) env.push(`THOTH_HOOK_URL=${shq(`http://${c.hookHost}:${String(c.hookPort)}/api/hook`)}`);
  if (c.brain) env.push(`THOTH_BRAIN_SETTINGS=${shq(c.brain.settings)}`);
  if (env.length === 0 || !(io.install ?? installHooks)(io.geminiDir)) return [];
  if (platform === 'win32' && c.brain) env.push('THOTH_BASH="$(cygpath -w "$BASH")"');
  env.push(`${NODE_ENV}=${shq(io.node ?? process.execPath)}`, `${SCRIPT_ENV}=${shq(io.script ?? AGY_HOOK)}`);
  return env;
}

export interface ClaudeEvent {
  event: string;
  payload: Json;
}

export function claudeEvent(input: unknown): ClaudeEvent | null {
  const i = obj(input);
  const name = str(i['hookEventName']);
  const base: Json = {
    session_id: str(i['conversationId']),
    cwd: str(i['cwd']),
    transcript_path: str(i['transcriptPath']),
  };
  if (name === 'PreInvocation' && i['invocationNum'] === 0)
    return {
      event: 'UserPromptSubmit',
      payload: { hook_event_name: 'UserPromptSubmit', ...base, prompt: str(i['lastUserInput']) },
    };
  if (name === 'Stop') {
    const extra = i['fullyIdle'] === false ? { background_tasks: [{ status: 'running' }] } : {};
    if (i['terminationReason'] === 'ERROR')
      return {
        event: 'StopFailure',
        payload: {
          hook_event_name: 'StopFailure',
          ...base,
          ...extra,
          error: str(i['error']).slice(0, 4096),
          model: str(i['modelName']).slice(0, 200),
        },
      };
    if (i['terminationReason'] === 'USER_CANCELED')
      return {
        event: 'Interrupt',
        payload: { hook_event_name: 'Interrupt', ...base, background_tasks: extra.background_tasks ?? [] },
      };
    return { event: 'Stop', payload: { hook_event_name: 'Stop', ...base, ...extra } };
  }
  return null;
}
