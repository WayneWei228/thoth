import fs from 'node:fs';
import process from 'node:process';

import { BRAIN_MAX_S, POST_MS, claudeEvent, hookReply, type ClaudeEvent } from './agy_hooks.ts';
import { hookContext, promptHookCommands, runHook } from './omp_extension.ts';

const env = (k: string): string => process.env[k] ?? '';

async function readStdin(limitMs: number): Promise<string> {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    let data = '';
    const timer = setTimeout(() => {
      resolve(data);
    }, limitMs);
    const done = (): void => {
      clearTimeout(timer);
      resolve(data);
    };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d: string) => {
      data += d;
    });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

export type Fetch = (url: string, init: RequestInit) => Promise<unknown>;

export async function post(ev: ClaudeEvent, url: string, pane: string, send: Fetch = fetch): Promise<void> {
  if (!url) return;
  try {
    await send(`${url}?event=${ev.event}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pane': pane },
      body: JSON.stringify(ev.payload),
      signal: AbortSignal.timeout(POST_MS),
    });
  } catch {}
}

export type Run = (command: string, timeout: number, input: string) => Promise<string>;

export async function brainContext(ev: ClaudeEvent, settingsText: string, run: Run = runHook): Promise<string> {
  const prompt = typeof ev.payload['prompt'] === 'string' ? ev.payload['prompt'] : '';
  if (ev.event !== 'UserPromptSubmit' || !prompt.trim()) return '';
  const input = JSON.stringify(ev.payload);
  const outs = await Promise.all(
    promptHookCommands(settingsText).map(({ command, timeout }) =>
      run(command, Math.min(timeout, BRAIN_MAX_S), input).then(hookContext, () => ''),
    ),
  );
  return outs.filter((c) => c !== '').join('\n\n');
}

function readText(file: string): string {
  if (!file) return '';
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export interface HookIo {
  url: string;
  pane: string;
  settingsText: string;
  send?: Fetch;
  run?: Run;
}

export async function handle(stdin: string, event: string, io: HookIo): Promise<Record<string, unknown>> {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(stdin);
  } catch {}
  const named = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  const input = { ...named, hookEventName: event };
  const ev = claudeEvent(input);
  if (!ev) return hookReply(input);
  const [, context] = await Promise.all([
    post(ev, io.url, io.pane, io.send),
    brainContext(ev, io.settingsText, io.run),
  ]);
  return hookReply(input, context);
}

export async function reply(stdin: string, event: string, io: HookIo): Promise<string> {
  let out = hookReply({ hookEventName: event });
  try {
    out = await handle(stdin, event, io);
  } catch {}
  return JSON.stringify(out);
}

if (import.meta.main) {
  const text = await reply(await readStdin(1000), process.argv[2] ?? '', {
    url: env('THOTH_HOOK_URL'),
    pane: env('TMUX_PANE'),
    settingsText: readText(env('THOTH_BRAIN_SETTINGS')),
  });
  process.stdout.write(`${text}\n`, () => {
    process.exit(0);
  });
}
