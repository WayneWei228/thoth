import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';

export const TOOL = '/usr/libexec/ApplicationFirewall/socketfilterfw';

function* questions(node: string): Generator<string[], boolean | null, string | null> {
  const state = yield ['--getglobalstate'];
  if (state === null) return null;
  if (!/enabled/i.test(state)) return false;
  const all = yield ['--getblockall'];
  if (all === null) return null;
  if (/enabled/i.test(all)) return true;
  const app = yield ['--getappblocked', node];
  if (app === null) return null;
  return /is blocked\.?\s*$/i.test(app);
}

type Plan = { answer: boolean | null; tool?: undefined } | { tool: string };

function plan(env: NodeJS.ProcessEnv): Plan {
  const fake = env['CC_SETUP_FAKE_FIREWALL'] ?? '';
  if (fake && !path.isAbsolute(fake)) return { answer: true };
  if (!fake && process.platform !== 'darwin') return { answer: null };
  return { tool: fake || TOOL };
}

export function blocksNodeSync(env: NodeJS.ProcessEnv = process.env, node: string = process.execPath): boolean | null {
  const p = plan(env);
  if (p.tool === undefined) return p.answer;
  const q = questions(node);
  let step = q.next(null);
  while (step.done !== true) {
    let text: string | null = null;
    try {
      text = execFileSync(p.tool, step.value, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
      });
    } catch {}
    step = q.next(text);
  }
  return step.value;
}

async function ask(env: NodeJS.ProcessEnv, node: string): Promise<boolean | null> {
  const p = plan(env);
  if (p.tool === undefined) return p.answer;
  const tool = p.tool;
  const q = questions(node);
  let step = q.next(null);
  while (step.done !== true) {
    const args = step.value;
    const text = await new Promise<string | null>((resolve) => {
      execFile(tool, args, { encoding: 'utf8', timeout: 3000 }, (err, out) => {
        resolve(err ? null : out);
      });
    });
    step = q.next(text);
  }
  return step.value;
}

interface Kept {
  key: string;
  pending: Promise<boolean | null> | null;
  at?: number;
  value?: boolean | null;
}
let kept: Kept | null = null;

export interface BlocksNodeOptions {
  env?: NodeJS.ProcessEnv;
  node?: string;
  maxAge?: number;
}

export function blocksNode({
  env = process.env,
  node = process.execPath,
  maxAge = 5000,
}: BlocksNodeOptions = {}): Promise<boolean | null> {
  const key = `${env['CC_SETUP_FAKE_FIREWALL'] ?? ''}\n${node}`;
  if (kept?.key === key) {
    if (kept.pending) return kept.pending;
    if (Date.now() - (kept.at ?? 0) < maxAge) return Promise.resolve(kept.value ?? null);
  }
  const entry: Kept = { key, pending: null };
  entry.pending = ask(env, node).then((value) => {
    Object.assign(entry, { value, at: Date.now(), pending: null });
    return value;
  });
  kept = entry;
  return entry.pending;
}

export function forget(): void {
  kept = null;
}
