// The panel's extension for oh-my-pi (omp, https://omp.sh), loaded with `omp -e <this file>` by
// lib/omp.ts command(). omp runs it in its own process (Bun), so it imports only node builtins.
// It gives an omp session what Claude Code and Codex get from the panel:
//   - state events: omp's extension events, sent to the panel's /api/hook as the Claude-format hook
//     events of lib/hookstate.ts (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse,
//     PermissionRequest, Stop, SessionEnd) with session_id, cwd and the session file;
//   - the brain's prompt hook (the same command Claude runs on UserPromptSubmit): its
//     additionalContext goes into the turn as a hidden message;
//   - the brain's MCP tools: the brain's stdio MCP server is started once and each of its tools is
//     registered as an omp tool.
// Settings come from the environment the panel sets on the command line:
//   THOTH_HOOK_URL       http://127.0.0.1:<port>/api/hook (absent: no state events)
//   THOTH_BRAIN_MCP      the brain's session-mcp.json (absent: no brain tools)
//   THOTH_BRAIN_SETTINGS the brain's session-settings.json (absent: no prompt hook)
// Only the main agent reports (subagents and the advisor also run extensions).
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';

/** The parts of omp's extension API this file uses (omp's own types are not installed here). */
interface SessionManagerLike {
  getSessionId?: () => string;
  getSessionFile?: () => string | undefined;
}
interface Ctx {
  cwd?: string;
  sessionManager?: SessionManagerLike;
  agent?: { kind?: string };
}
interface ToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}
interface ToolDefinition {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (id: string, params: unknown) => Promise<ToolResult>;
}
export interface Pi {
  on: (event: string, handler: (event: Record<string, unknown>, ctx: Ctx) => unknown) => void;
  registerTool?: (tool: ToolDefinition) => void;
  setLabel?: (label: string) => void;
}

const env = (k: string): string => process.env[k] ?? '';
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

// omp's tool names and argument fields → the Claude names lib/hookstate.ts askOf reads
// (a format translation of omp's own built-in tools, like lib/codex.ts toolSummary)
export function claudeTool(name: string, args: unknown): { tool_name: string; tool_input: Record<string, unknown> } {
  const a = obj(args);
  const file = str(a['path']) || str(a['file_path']);
  switch (name) {
    case 'bash': {
      return { tool_name: 'Bash', tool_input: { command: str(a['command']) } };
    }
    case 'edit': {
      return { tool_name: 'Edit', tool_input: { file_path: file } };
    }
    case 'write': {
      return { tool_name: 'Write', tool_input: { file_path: file } };
    }
    case 'read': {
      return { tool_name: 'Read', tool_input: { file_path: file } };
    }
    default: {
      return { tool_name: name, tool_input: a };
    }
  }
}

/** Is this the session's main agent (not a subagent, not the advisor)? */
const isMain = (ctx: Ctx): boolean => (ctx.agent?.kind ?? 'main') === 'main';

function ids(ctx: Ctx): { session_id: string; cwd: string; transcript_path: string } {
  const sm = ctx.sessionManager;
  return {
    session_id: sm?.getSessionId?.() ?? '',
    cwd: ctx.cwd ?? process.cwd(),
    transcript_path: sm?.getSessionFile?.() ?? '',
  };
}

/** Send one event to the panel. Never throws and gives up after 1 s, like the curl hooks. */
async function post(event: string, ctx: Ctx, extra: Record<string, unknown> = {}): Promise<void> {
  const url = env('THOTH_HOOK_URL');
  if (!url || !isMain(ctx)) return;
  try {
    await fetch(`${url}?event=${event}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pane': env('TMUX_PANE') },
      body: JSON.stringify({ hook_event_name: event, ...ids(ctx), ...extra }),
      signal: AbortSignal.timeout(1000),
    });
  } catch {
    /* the panel is not running: no state */
  }
}

// ---------- the brain's prompt hook ----------

interface HookGroup {
  hooks?: { type?: string; command?: string; timeout?: number }[];
}

/** The commands of the brain's UserPromptSubmit hook (session-settings.json). */
export function promptHookCommands(settingsText: string): { command: string; timeout: number }[] {
  try {
    const groups = obj(obj(JSON.parse(settingsText))['hooks'])['UserPromptSubmit'];
    if (!Array.isArray(groups)) return [];
    return (groups as HookGroup[]).flatMap((g) =>
      (g.hooks ?? [])
        .filter((h) => h.type === 'command' && typeof h.command === 'string' && h.command !== '')
        .map((h) => ({ command: h.command ?? '', timeout: typeof h.timeout === 'number' ? h.timeout : 60 })),
    );
  } catch {
    return [];
  }
}

/** The additionalContext of a Claude-format hook's output (JSON), or the plain text it printed. */
export function hookContext(stdout: string): string {
  const out = stdout.trim();
  if (!out) return '';
  try {
    const j = obj(JSON.parse(out));
    return str(obj(j['hookSpecificOutput'])['additionalContext']).trim();
  } catch {
    return out;
  }
}

function runHook(command: string, timeout: number, input: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => {
      child.kill();
    }, timeout * 1000);
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve('');
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out);
    });
    child.stdin.end(input);
  });
}

async function brainContext(prompt: string, ctx: Ctx): Promise<string> {
  const file = env('THOTH_BRAIN_SETTINGS');
  if (!file || !prompt.trim()) return '';
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
  const parts: string[] = [];
  for (const { command, timeout } of promptHookCommands(text)) {
    const input = JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, ...ids(ctx) });
    const c = hookContext(await runHook(command, timeout, input));
    if (c) parts.push(c);
  }
  return parts.join('\n\n');
}

// ---------- the brain's MCP tools (a small stdio MCP client) ----------

interface McpTool {
  name?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

class Mcp {
  private next = 1;
  private buf = '';
  private readonly waiting = new Map<number, (v: Record<string, unknown>) => void>();
  private readonly child: ChildProcess;
  constructor(child: ChildProcess) {
    this.child = child;
    child.stdout?.on('data', (d: Buffer) => {
      this.buf += d.toString('utf8');
      let nl = this.buf.indexOf('\n');
      while (nl >= 0) {
        const line = this.buf.slice(0, nl);
        this.buf = this.buf.slice(nl + 1);
        try {
          const j = obj(JSON.parse(line));
          const id = j['id'];
          if (typeof id === 'number') {
            this.waiting.get(id)?.(j);
            this.waiting.delete(id);
          }
        } catch {
          /* not a JSON-RPC line */
        }
        nl = this.buf.indexOf('\n');
      }
    });
  }
  request(method: string, params: unknown, timeoutMs: number): Promise<Record<string, unknown>> {
    const id = this.next++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve({ error: { message: `${method}: no answer in ${String(timeoutMs / 1000)} s` } });
      }, timeoutMs);
      this.waiting.set(id, (v) => {
        clearTimeout(timer);
        resolve(v);
      });
      this.child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  notify(method: string): void {
    this.child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  }
}

interface McpServer {
  command?: unknown;
  args?: unknown;
  env?: unknown;
}

/** The brain's MCP servers from session-mcp.json: [name, server] with a command. */
export function mcpServers(text: string): [string, { command: string; args: string[]; env: Record<string, string> }][] {
  try {
    const servers = obj(obj(JSON.parse(text))['mcpServers']);
    return Object.entries(servers).flatMap(([name, raw]) => {
      const s = obj(raw) as McpServer;
      if (!/^[\w-]+$/.test(name) || typeof s.command !== 'string' || !s.command) return [];
      const args = Array.isArray(s.args) ? s.args.filter((a): a is string => typeof a === 'string') : [];
      const e = Object.fromEntries(
        Object.entries(obj(s.env)).filter((kv): kv is [string, string] => typeof kv[1] === 'string'),
      );
      return [[name, { command: s.command, args, env: e }]];
    });
  } catch {
    return [];
  }
}

/** The text of an MCP tools/call result. */
export function mcpText(res: Record<string, unknown>): ToolResult {
  const err = obj(res['error']);
  if (Object.keys(err).length > 0)
    return { content: [{ type: 'text', text: str(err['message']) || 'MCP error' }], isError: true };
  const r = obj(res['result']);
  const content = Array.isArray(r['content']) ? (r['content'] as unknown[]) : [];
  const text = content
    .map((c) => obj(c))
    .filter((c) => c['type'] === 'text')
    .map((c) => str(c['text']))
    .join('\n');
  return { content: [{ type: 'text', text }], isError: r['isError'] === true };
}

let toolsStarted = false;
async function startBrainTools(pi: Pi): Promise<void> {
  const file = env('THOTH_BRAIN_MCP');
  if (toolsStarted || !file || !pi.registerTool) return;
  toolsStarted = true;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const [, s] of mcpServers(text)) {
    const child = spawn(s.command, s.args, { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ...s.env } });
    child.on('error', () => {
      /* the server did not start: no tools */
    });
    child.unref();
    const mcp = new Mcp(child);
    const init = await mcp.request(
      'initialize',
      { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'thoth-omp', version: '1' } },
      10_000,
    );
    if ('error' in init) continue;
    mcp.notify('notifications/initialized');
    const list = obj((await mcp.request('tools/list', {}, 10_000))['result'])['tools'];
    for (const t of Array.isArray(list) ? (list as McpTool[]) : []) {
      const name = t.name ?? '';
      if (!/^[\w-]+$/.test(name)) continue;
      pi.registerTool({
        name,
        label: name,
        description: t.description ?? name,
        parameters: t.inputSchema ?? { type: 'object', properties: {} },
        execute: async (_id, params) =>
          mcpText(await mcp.request('tools/call', { name, arguments: params ?? {} }, 120_000)),
      });
    }
  }
}

// ---------- the extension ----------

export default function thoth(pi: Pi): void {
  pi.setLabel?.('Thoth');
  const inputs = new Map<string, unknown>(); // toolCallId -> args (for an approval question)

  pi.on('session_start', async (_e, ctx) => {
    await post('SessionStart', ctx);
    await startBrainTools(pi);
  });
  // /new and /resume inside omp: the window now shows another session
  pi.on('session_switch', (_e, ctx) => post('SessionStart', ctx));
  pi.on('before_agent_start', async (e, ctx) => {
    if (str(e['reason']) === 'revive' || !isMain(ctx)) return undefined;
    const prompt = str(e['prompt']);
    await post('UserPromptSubmit', ctx, { prompt });
    const context = await brainContext(prompt, ctx);
    return context ? { message: { customType: 'thoth-brain', content: context, display: false } } : undefined;
  });
  pi.on('tool_call', (e) => {
    inputs.set(str(e['toolCallId']), e['input']);
  });
  pi.on('tool_execution_start', (e, ctx) => post('PreToolUse', ctx, claudeTool(str(e['toolName']), e['args'])));
  pi.on('tool_execution_end', (e, ctx) => {
    inputs.delete(str(e['toolCallId']));
    return post('PostToolUse', ctx, claudeTool(str(e['toolName']), e['args']));
  });
  pi.on('tool_approval_requested', (e, ctx) =>
    post('PermissionRequest', ctx, claudeTool(str(e['toolName']), e['args'] ?? inputs.get(str(e['toolCallId'])))),
  );
  // approved: the tool runs (working); denied: the turn goes on without it (also working)
  pi.on('tool_approval_resolved', (e, ctx) => post('PostToolUse', ctx, claudeTool(str(e['toolName']), {})));
  pi.on('agent_end', (e, ctx) => (e['willContinue'] === true ? undefined : post('Stop', ctx)));
  pi.on('session_shutdown', (_e, ctx) => post('SessionEnd', ctx));
}
