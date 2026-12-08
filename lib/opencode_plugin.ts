import fs from 'node:fs';

import { hookContext, promptHookCommands, runHook } from './omp_extension.ts';
import { contextPart, type Event, newTracker, onEvent, onPrompt, type Part, type Post } from './opencode_hooks.ts';

interface PluginInput {
  directory?: string;
}

const env = (k: string): string => process.env[k] ?? '';
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

async function send(post: Post, cwd: string): Promise<void> {
  const url = env('THOTH_HOOK_URL');
  if (!url) return;
  try {
    await fetch(`${url}?event=${post.event}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pane': env('TMUX_PANE') },
      body: JSON.stringify({
        hook_event_name: post.event,
        session_id: post.sid,
        cwd,
        transcript_path: '',
        ...post.extra,
      }),
      signal: AbortSignal.timeout(1000),
    });
  } catch {}
}

async function brainContext(prompt: string, sid: string, cwd: string): Promise<string> {
  const file = env('THOTH_BRAIN_SETTINGS');
  if (!file || !prompt) return '';
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
  const out: string[] = [];
  for (const { command, timeout } of promptHookCommands(text)) {
    const input = JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, session_id: sid, cwd });
    const c = hookContext(await runHook(command, timeout, input));
    if (c) out.push(c);
  }
  return out.join('\n\n');
}

export const ThothOpenCode = async (input: PluginInput): Promise<Record<string, unknown>> => {
  const cwd = input.directory ?? process.cwd();
  const t = newTracker();
  const flush = async (posts: readonly Post[]): Promise<void> => {
    for (const p of posts) await send(p, cwd);
  };
  return Promise.resolve({
    event: async ({ event }: { event: Event }) => {
      await flush(onEvent(t, event));
    },
    'chat.message': async (inp: { sessionID?: string }, out: { parts: Part[] }) => {
      const r = onPrompt(t, str(inp.sessionID), out.parts);
      if (!r) return;
      await flush(r.posts);
      const part = contextPart(out.parts, await brainContext(r.prompt, t.sid, cwd));
      if (part) out.parts.push(part);
    },
  });
};
