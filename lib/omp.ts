// oh-my-pi sessions in the panel (https://omp.sh, binary `omp`): the same tmux window model as
// Claude Code and Codex, but the window runs omp. This file holds everything that is omp-specific:
//   - the command the panel types (the panel's extension lib/omp_extension.ts with -e: state events
//     to /api/hook, the brain's prompt hook and MCP tools; the user's ~/.omp is not changed),
//   - the screen parser (idle / working / needs + menu options), tested against saved screens,
//   - the session files in ~/.omp/agent/sessions/<folder>/<time>_<id>.jsonl: the file of an id, the
//     last reply and prompt, the chat items and the history of a folder,
//   - omp running outside the panel (a terminal).
// Checked with omp 19.1.0 (2026-11-22).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { AssistantItem, ChatItem, ImageRef, ToolBlock } from './chat.ts';
import type { BrainFiles } from './claude_args.ts';
import type { MenuOption, ScreenState } from './screen.ts';
import { ne } from './truthy.ts';

const ANSI = new RegExp(String.raw`${String.fromCodePoint(27)}\[[\d;?]*[A-Za-z]`, 'g');
// omp session ids are UUIDv7 (a UUID like Claude's and Codex's)
const SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const shq = (s: string): string => `'${s.replaceAll("'", String.raw`'\''`)}'`;
const at0 = (lines: readonly string[], i: number): string => lines[i] ?? '';
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** omp's agent folder: PI_CODING_AGENT_DIR, else ~/.omp/agent (omp's own rule for the default profile). */
export const agentDir = (): string =>
  (process.env['PI_CODING_AGENT_DIR'] ?? '') || path.join(os.homedir(), '.omp', 'agent');
const sessionsRoot = (): string => path.join(agentDir(), 'sessions');

// ---------- command ----------

/** The panel's extension file (next to this one). */
export const EXTENSION = path.join(import.meta.dirname, 'omp_extension.ts');

/**
 * The full command line for a window: a new session, or `--resume <sid>`.
 * hookUrl: this server's /api/hook ('' = no state events); brain: the brain's session files or null.
 * --allow-home: omp otherwise moves a session started in ~ to a temporary folder.
 */
export function command(sid: string | null | undefined, brain: BrainFiles | null | undefined, hookUrl = ''): string {
  const envs: string[] = [];
  if (hookUrl) envs.push(`THOTH_HOOK_URL=${shq(hookUrl)}`);
  if (brain) envs.push(`THOTH_BRAIN_MCP=${shq(brain.mcp)}`, `THOTH_BRAIN_SETTINGS=${shq(brain.settings)}`);
  const resume = ne(sid) && SID.test(sid) ? ` --resume ${sid}` : '';
  return `${envs.length ? `env ${envs.join(' ')} ` : ''}omp -e ${shq(EXTENSION)} --allow-home${resume}`;
}

export interface Availability {
  available: boolean;
  version?: string;
  reason?: string;
}

const INSTALL = 'curl -fsSL https://omp.sh/install | sh';
/** Is omp installed? { available, reason, version } (cached for a minute). */
let availCache: { t: number; v: Availability } | null = null;
export function availability(): Availability {
  if (availCache && Date.now() - availCache.t < 60_000) return availCache.v;
  let v: Availability;
  try {
    const out = execFileSync('omp', ['--version'], {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    // omp keeps its sign-ins in agent.db; it also takes the providers' API key variables
    const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY'];
    const loggedIn = fs.existsSync(path.join(agentDir(), 'agent.db')) || keys.some((k) => ne(process.env[k]));
    v = loggedIn
      ? { available: true, version: out }
      : { available: true, version: out, reason: 'oh-my-pi is installed but not signed in. Run omp and sign in.' };
  } catch {
    v = { available: false, reason: `oh-my-pi is not installed. Install it with: ${INSTALL}` };
  }
  availCache = { t: Date.now(), v };
  return v;
}

// ---------- screen ----------

function screenLines(text: string | null | undefined): string[] {
  const lines = (text ?? '')
    .replace(ANSI, '')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''));
  while (lines.length > 0 && !at0(lines, lines.length - 1).trim()) lines.pop();
  return lines;
}

/** A line without the box border omp draws around a menu ("│ … │", a scroll bar "█" or "│" at the end). */
const unboxed = (l: string): string => l.replace(/^\s*│ ?/, '').replace(/\s*[│█]\s*[│█]?$/, '');
// the status line: idle " π > model > folder …", working " ⠼ 4s > model > …"
const STATUS = /^\s*(π|[⠀-⣿])\s.*>/;
const WORKING = /^\s*[⠀-⣿]\s+\d/;
const MENU_HINT = /⏎ (select|confirm)/;
const OPT = /^(\s*)(❯|\s)\s(\S.*)$/; // "❯ Approve" or "  Deny" (after unboxed)

/** The index of the last status line, or -1. */
function statusAt(lines: readonly string[]): number {
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 12); i--) if (STATUS.test(at0(lines, i))) return i;
  return -1;
}

/**
 * omp's screen -> { state, last, options, selected, question, live } (same shape as lib/screen.ts
 * parseScreen for Claude). States: 'needs' (a "❯" menu with a "⏎ select" hint: a tool approval,
 * the first-run setup, a picker), 'working' (the status line starts with a spinner and the time),
 * else 'idle'. omp's menus have no numbers: options are numbered 1..n in screen order.
 */
export function parseScreen(text: string | null | undefined): ScreenState {
  const lines = screenLines(text);
  const tail = lines.slice(-40).map((l) => unboxed(l));

  let at = -1;
  for (let i = tail.length - 1; i >= Math.max(0, tail.length - 25); i--) {
    if (OPT.exec(at0(tail, i))?.[2] === '❯') {
      at = i;
      break;
    }
  }
  const options: MenuOption[] = [];
  let selected = -1,
    question = '',
    hinted = false;
  if (at >= 0) {
    const indent = (OPT.exec(at0(tail, at))?.[1] ?? '').length;
    const isOpt = (l: string): boolean => {
      const m = OPT.exec(l);
      return m !== null && (m[1] ?? '').length === indent && !/^[─├╰╭]/.test(m[3] ?? '');
    };
    let a = at,
      b = at;
    while (a - 1 >= 0 && isOpt(at0(tail, a - 1))) a--;
    while (b + 1 < tail.length && isOpt(at0(tail, b + 1))) b++;
    for (let i = a; i <= b; i++) {
      const m = OPT.exec(at0(tail, i));
      const label = (m?.[3] ?? '').replaceAll(/\s{2,}/g, ' ').trim();
      options.push({ n: options.length + 1, label });
      if (i === at) selected = options.length;
    }
    for (let i = b + 1; i < Math.min(tail.length, b + 8); i++)
      if (MENU_HINT.test(at0(tail, i))) {
        hinted = true;
        break;
      }
    // the box title ("╭─ Allow tool: bash ───") or the heading above, plus the command it asks about
    for (let i = a - 1; i >= Math.max(0, a - 12); i--) {
      const title = /^\s*╭─+\s*(.*?)\s*─+╮?\s*$/.exec(at0(tail, i));
      if (title) {
        question = title[1] ?? '';
        break;
      }
    }
    if (!question)
      question =
        tail
          .slice(Math.max(0, a - 6), a)
          .map((l) => l.trim())
          .findLast((l) => l !== '' && !/^[─╭╰├]/.test(l)) ?? '';
    const detail = tail
      .slice(Math.max(0, a - 4), a)
      .map((l) => l.trim())
      .find((l) => /^Command:\s/.test(l));
    if (detail !== undefined) question += ` (${detail.replace(/^Command:\s*/, '')})`;
  }
  const validMenu = options.length >= 2 && selected > 0 && hinted;

  const st = statusAt(lines);
  const working = st >= 0 && WORKING.test(at0(lines, st));
  let live = '';
  if (working)
    for (let i = st - 1; i >= Math.max(0, st - 6); i--) {
      const m = /^\s*⎋\s+(\S.*?)\s{2,}|^\s*⎋\s+(\S.*)$/.exec(at0(lines, i));
      if (m) {
        live = (m[1] ?? m[2] ?? '').trim();
        break;
      }
    }

  let state: ScreenState['state'];
  if (validMenu) state = 'needs';
  else if (working) state = 'working';
  else state = 'idle';

  return {
    state,
    last: '', // the session file has the reply (info())
    options: validMenu ? options : [],
    selected,
    question: validMenu ? question : '',
    live: state === 'working' ? live : '',
  };
}

/** The text in omp's input box: the lines below the status line ("╰─ text", wrapped lines indented). */
export function inputBoxText(screen: string | null | undefined): string {
  const lines = screenLines(screen);
  const st = statusAt(lines);
  if (st < 0) return '';
  const first = at0(lines, st + 1);
  const m = /^╰─ (.*)$/.exec(first);
  if (!m) return '';
  // an empty box shows only a hint far to the right ("⇧⇥ to change thinking effort")
  const body = m[1] ?? '';
  if (/^\s{2,}/.test(body)) return '';
  const parts = [body.replace(/\s{4,}\S.*$/, '')];
  for (let i = st + 2; i < lines.length && /^ {3}\S/.test(at0(lines, i)); i++) parts.push(at0(lines, i).trim());
  return parts.join(' ').trim();
}

// ---------- session files (~/.omp/agent/sessions/<folder>/<time>_<id>.jsonl) ----------

export interface SessionMeta {
  id: string;
  cwd: string;
  timestamp: string;
  title: string;
  parent: string;
}

const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
const parseLine = (line: string | undefined): Record<string, unknown> | null => {
  try {
    const j: unknown = JSON.parse(line ?? '');
    return typeof j === 'object' && j !== null ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const metaCache = new Map<string, SessionMeta>(); // file -> meta (the header never changes)
/** The session header (and the fixed-size title line before it) of a session file. */
export function readMeta(file: string): SessionMeta | null {
  const hit = metaCache.get(file);
  if (hit) return hit;
  let meta: SessionMeta | null = null;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16_384);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    for (const l of buf.subarray(0, n).toString('utf8').split('\n').slice(0, 3)) {
      const j = parseLine(l);
      if (j?.['type'] !== 'session') continue;
      meta = {
        id: str(j['id']),
        cwd: str(j['cwd']),
        timestamp: str(j['timestamp']),
        title: str(j['title']),
        parent: str(j['parentSession']),
      };
      break;
    }
  } catch {
    meta = null;
  }
  if (meta !== null && meta.id !== '') metaCache.set(file, meta);
  return meta !== null && meta.id !== '' ? meta : null;
}

/** All main session files (one folder level under sessions/; subagent files live deeper), newest first. */
function sessionFiles(): string[] {
  const root = sessionsRoot();
  const ls = (d: string): string[] => {
    try {
      return fs.readdirSync(d);
    } catch {
      return [];
    }
  };
  const out: { f: string; name: string }[] = [];
  for (const d of ls(root))
    for (const f of ls(path.join(root, d)))
      if (/^.+_[\da-f-]{36}\.jsonl$/.test(f)) out.push({ f: path.join(root, d, f), name: f });
  // the file name starts with the time it was made (ISO, sortable)
  return out.toSorted((a, b) => (a.name < b.name ? 1 : -1)).map((x) => x.f);
}

const fileCache = new Map<string, string>(); // sid -> file
// sid -> the file its SessionStart named before omp wrote it (omp writes it with the first message):
// polls wait for that file instead of searching every session folder again and again
const pending = new Map<string, string>();
export function sessionFile(sid: string | null | undefined): string | null {
  if (!ne(sid) || !SID.test(sid)) return null;
  const c = fileCache.get(sid);
  if (c !== undefined && fs.existsSync(c)) return c;
  const p = pending.get(sid);
  if (p !== undefined) {
    if (!fs.existsSync(p)) return null;
    pending.delete(sid);
    fileCache.set(sid, p);
    return p;
  }
  const f = sessionFiles().find((x) => x.endsWith(`_${sid}.jsonl`)) ?? null;
  if (ne(f)) fileCache.set(sid, f);
  return f;
}

/** Remember the file a session's SessionStart event named (lib/omp_extension.ts sends it): only a
 * file of that id inside omp's own sessions folder (a hook payload is not trusted to name others). */
export function noteFile(sid: string, file: string): void {
  if (!SID.test(sid) || !file.endsWith(`_${sid}.jsonl`)) return;
  const root = real(sessionsRoot()) + path.sep;
  // a file not written yet: its folder must be inside omp's sessions folder
  const where = fs.existsSync(file) ? real(file) : path.join(real(path.dirname(file)), path.basename(file));
  if (!where.startsWith(root)) return;
  if (fs.existsSync(file)) fileCache.set(sid, file);
  else pending.set(sid, file);
}

/** The first `head` and last `tail` bytes of a file (all of it when small): a session file can be
 * many MB (images, provider data) and is read on every poll while it changes. */
function headTail(file: string, head: number, tail: number): { head: string; tail: string } {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const read = (at: number, n: number): string => {
      const buf = Buffer.alloc(n);
      const got = fs.readSync(fd, buf, 0, n, at);
      return buf.subarray(0, got).toString('utf8');
    };
    if (size <= head + tail) {
      const all = read(0, size);
      return { head: all, tail: all };
    }
    return { head: read(0, head), tail: read(size - tail, tail) };
  } finally {
    fs.closeSync(fd);
  }
}
const TAIL_BYTES = 1024 * 1024;
const HEAD_BYTES = 256 * 1024;

/**
 * The session a new omp window started: the oldest session in `folder` that began after `sinceMs`
 * (with 5 s slack) and is not some other window's (`claimed`). omp writes the file with the first
 * message; the extension's SessionStart event names the session before that.
 */
export function discover(folder: string, sinceMs: number, claimed: Set<string> = new Set()): string {
  const want = real(folder);
  let best: { sid: string; t: number; file: string } | null = null;
  for (const f of sessionFiles().slice(0, 400)) {
    const m = readMeta(f);
    if (!m || claimed.has(m.id)) continue;
    const t = Date.parse(m.timestamp) || 0;
    if (t < sinceMs - 5000 || real(m.cwd) !== want) continue;
    if (!best || t < best.t) best = { sid: m.id, t, file: f };
  }
  if (best) fileCache.set(best.sid, best.file);
  return best ? best.sid : '';
}

interface Message {
  role?: string;
  content?: unknown;
  attribution?: string;
  stopReason?: string;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
}
interface Part {
  type?: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  intent?: string;
  data?: string;
  mimeType?: string;
}
const parts = (content: unknown): Part[] => {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? (content as unknown[]).map((c) => obj(c) as Part) : [];
};
const textOf = (content: unknown): string =>
  parts(content)
    .filter((p) => p.type === 'text')
    .map((p) => p.text ?? '')
    .join(' ');
/** A message the person typed (not one an extension or omp added). */
const isTyped = (m: Message): boolean => m.role === 'user' && (m.attribution ?? 'user') === 'user';

// the entries of the conversation itself; omp also writes bookkeeping entries (model_usage of a
// background job: a title, a skill description) later, under the leaf of the time the job began,
// so the last line is not always on the branch on screen (found in the step 9 run)
const CONVERSATION = new Set(['message', 'custom_message', 'branch_summary', 'compaction']);

/**
 * The entries of the active branch, oldest first. A session file is a tree (parentId); the branch
 * on screen is the path from the newest conversation entry back to the root.
 */
export function activeBranch(jsonl: string): Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  let last = '';
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    const j = parseLine(line);
    const id = str(j?.['id']);
    if (!j || !id || j['type'] === 'session') continue;
    byId.set(id, j);
    if (CONVERSATION.has(str(j['type']))) last = id;
  }
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (let id = last; id && !seen.has(id);) {
    const e = byId.get(id);
    if (!e) break;
    seen.add(id);
    out.push(e);
    id = str(e['parentId']);
  }
  return out.toReversed();
}

export interface OmpInfo {
  reply: string;
  prompt: string;
  title: string;
  mtime: number;
  lastMsg: number;
  busy: boolean;
}

/** The newest title of a session file: the newest title_change in `tail`, else the fixed-size title
 * line omp keeps at the start of the file (`head`). */
function titleOf(head: string, tail = ''): string {
  let title = '';
  for (const line of tail.split('\n')) {
    if (!line.includes('"title_change"')) continue;
    const j = parseLine(line);
    if (j?.['type'] === 'title_change') title = str(j['title']) || title;
  }
  if (title) return title;
  const first = parseLine(head.split('\n', 1)[0]);
  return first?.['type'] === 'title' ? str(first['title']) : '';
}

/** Last reply, last prompt, title and time of the newest message: same shape as transcriptInfo. */
const infoCache = new Map<string, { mtime: number; v: OmpInfo }>();
export function info(sid: string): OmpInfo | null {
  const file = sessionFile(sid);
  if (!ne(file)) return null;
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const c = infoCache.get(file);
  if (c?.mtime === st.mtimeMs) return c.v;
  let ht: { head: string; tail: string };
  try {
    ht = headTail(file, 1024, TAIL_BYTES);
  } catch {
    return null;
  }
  let reply = '',
    prompt = '',
    lastMsg = 0,
    busy: boolean | null = null;
  // the newest part is enough for the last turn (a cut first line does not parse and is skipped)
  const branch = activeBranch(ht.tail);
  for (let i = branch.length - 1; i >= 0 && (!reply || !prompt || busy === null); i--) {
    const e = branch[i] ?? {};
    if (e['type'] !== 'message') continue;
    const m = obj(e['message']) as Message;
    // a turn runs while the newest message waits for an answer: a prompt, a tool result, a tool call
    if (busy === null) busy = m.role === 'user' || m.role === 'toolResult' || m.stopReason === 'toolUse';
    const t = textOf(m.content).replaceAll(/\s+/g, ' ').trim();
    if (!t) continue;
    if (m.role === 'assistant' && !reply) {
      reply = t.slice(0, 300);
      if (!lastMsg) lastMsg = Date.parse(str(e['timestamp'])) || 0;
    }
    if (isTyped(m) && !prompt) {
      prompt = t.slice(0, 200);
      if (!lastMsg) lastMsg = Date.parse(str(e['timestamp'])) || 0;
    }
  }
  const v: OmpInfo = {
    reply,
    prompt,
    title: titleOf(ht.head, ht.tail),
    mtime: st.mtimeMs,
    lastMsg,
    busy: busy === true,
  };
  infoCache.set(file, { mtime: st.mtimeMs, v });
  return v;
}

/** A tool call's one-line summary: the command for bash, the file for file tools. */
function toolSummary(name: string, args: unknown): { name: string; summary: string; detail?: string } {
  const a = obj(args);
  const command = str(a['command']);
  if (name === 'bash' && command) {
    const summary = command.replaceAll(/\s+/g, ' ').slice(0, 160);
    const detail = command.trim().slice(0, 4000);
    return { name: 'Bash', summary, ...(detail !== summary ? { detail } : {}) };
  }
  const file = str(a['path']) || str(a['file_path']);
  if (file) return { name: name.charAt(0).toUpperCase() + name.slice(1), summary: file };
  const intent = str(a['i']);
  const rest = Object.fromEntries(Object.entries(a).filter(([k, v]) => k !== 'i' && v !== null));
  const summary = intent || JSON.stringify(rest);
  return { name, summary: summary.replaceAll(/\s+/g, ' ').slice(0, 160) };
}

const hide = (o: object, k: string, v: unknown): void => {
  Object.defineProperty(o, k, { value: v, enumerable: false, writable: true });
};

/** Chat items (same shape as lib/chat.ts parseTranscript) from a session file's text. */
export function parseSession(jsonl: string | null | undefined, { limit = 200 }: { limit?: number } = {}): ChatItem[] {
  const text = jsonl ?? '';
  let cwd = '';
  for (const l of text.split('\n').slice(0, 3)) {
    const j = parseLine(l);
    if (j?.['type'] === 'session') cwd = str(j['cwd']);
  }
  const items: ChatItem[] = [];
  const tools = new Map<string, ToolBlock>();
  let current: AssistantItem | null = null;
  // the assistant item being built (asst() sets it; a getter keeps its declared type)
  const cur = (): AssistantItem | null => current;
  for (const e of activeBranch(text)) {
    if (e['type'] !== 'message') continue;
    const m = obj(e['message']) as Message;
    const ts = str(e['timestamp']) || undefined;
    const id = str(e['id']);
    const asst = (): AssistantItem => {
      if (!current) {
        current = { id: id || `a${String(items.length)}`, role: 'assistant', ts, endTs: ts, blocks: [] };
        hide(current, 'cwd', cwd);
        items.push(current);
      }
      current.endTs = ts;
      return current;
    };
    if (m.role === 'user') {
      if (!isTyped(m)) continue;
      const t = textOf(m.content).trim();
      const images: ImageRef[] = parts(m.content)
        .filter((p) => p.type === 'image' && ne(p.data))
        .map((p) => ({ src: `data:${p.mimeType ?? 'image/png'};base64,${p.data ?? ''}` }));
      if (!t && !images.length) continue;
      items.push({ id: id || `u${String(items.length)}`, role: 'user', ts, text: t, images, files: [] });
      current = null;
    } else if (m.role === 'assistant') {
      for (const p of parts(m.content)) {
        if (p.type === 'text' && (p.text ?? '').trim())
          asst().blocks.push({ type: 'text', text: (p.text ?? '').trim() });
        else if (p.type === 'thinking' && (p.thinking ?? '').trim()) {
          const a = asst();
          a.blocks.push({
            type: 'thinking',
            text: (p.thinking ?? '').trim(),
            seconds: null,
            key: `${a.id}:${String(a.blocks.length)}`,
          });
        } else if (p.type === 'toolCall') {
          const { name, summary, detail } = toolSummary(p.name ?? 'tool', p.arguments);
          const t: ToolBlock = { type: 'tool', id: p.id, name, summary, status: 'running', result: '', images: [] };
          if (ne(detail)) t.detail = detail;
          hide(t, 'cwd', cwd);
          tools.set(p.id ?? '', t);
          asst().blocks.push(t);
        }
      }
    } else if (m.role === 'toolResult') {
      const t = tools.get(m.toolCallId ?? '');
      if (!t) continue;
      const out = textOf(m.content);
      t.status = m.isError === true ? 'error' : 'done';
      t.result = out.slice(0, 2000);
      hide(t, 'fullResult', out.slice(0, 256 * 1024));
      const open = cur();
      if (open) open.endTs = ts;
    }
  }
  const out = items.filter((it) => it.role === 'user' || it.blocks.length > 0);
  let turnStart: string | undefined;
  for (const [i, it] of out.entries()) {
    if (it.role === 'user') {
      turnStart = it.ts;
      continue;
    }
    const next = out[i + 1];
    it.endsTurn = !next || next.role === 'user';
    if (it.endsTurn && ne(turnStart) && ne(it.endTs)) {
      const secs = Math.round((Date.parse(it.endTs) - Date.parse(turnStart)) / 1000);
      if (secs > 0) it.turnSeconds = secs;
    }
  }
  return out.slice(-limit);
}

export interface OmpChat {
  sid: string;
  mtime: number;
  items: ChatItem[];
}

/** Chat for an omp session id: { sid, mtime, items } (cached by file time). */
const chatCache = new Map<string, { mtime: number; v: OmpChat }>();
export function chat(sid: string | null | undefined, limit = 300): OmpChat {
  const id = sid ?? '';
  const file = sessionFile(sid);
  if (!ne(file)) return { sid: id, mtime: 0, items: [] };
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return { sid: id, mtime: 0, items: [] };
  }
  const c = chatCache.get(file);
  if (c?.mtime === st.mtimeMs) return c.v;
  const v = { sid: id, mtime: st.mtimeMs, items: parseSession(fs.readFileSync(file, 'utf8'), { limit }) };
  chatCache.set(file, { mtime: st.mtimeMs, v });
  return v;
}

/** The (user, assistant) text turns of a session, oldest first: for a brief (lib/brief.ts). */
export function dialogue(sid: string): { role: 'user' | 'assistant'; text: string }[] {
  return chat(sid).items.map((it) =>
    it.role === 'user'
      ? { role: 'user' as const, text: it.text }
      : {
          role: 'assistant' as const,
          text: it.blocks
            .filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('\n'),
        },
  );
}

export interface HistoryEntry {
  sid: string;
  mtime: number;
  title: string;
  first: string;
  agent: 'omp';
}

/** The first message the person typed in a session file. */
function firstMessage(text: string): string {
  for (const line of text.split('\n')) {
    if (!line.includes('"role":"user"')) continue;
    const j = parseLine(line);
    if (j?.['type'] !== 'message') continue;
    const m = obj(j['message']) as Message;
    const t = isTyped(m) ? textOf(m.content).replaceAll(/\s+/g, ' ').trim() : '';
    if (t) return t.slice(0, 140);
  }
  return '';
}

/** Previous omp conversations in a folder (for "resume"), newest first: { sid, mtime, title, first, agent }. */
export function history(folder: string, max = 25): HistoryEntry[] {
  const want = real(folder),
    out: HistoryEntry[] = [];
  for (const f of sessionFiles()) {
    const m = readMeta(f);
    if (!m || m.parent || real(m.cwd) !== want) continue;
    let mtime: number, ht: { head: string; tail: string };
    try {
      mtime = fs.statSync(f).mtimeMs;
      ht = headTail(f, HEAD_BYTES, 64 * 1024);
    } catch {
      continue;
    }
    const first = firstMessage(ht.head);
    if (!first) continue;
    out.push({ sid: m.id, mtime, title: titleOf(ht.head, ht.tail), first, agent: 'omp' });
    if (out.length >= max) break;
  }
  return out.toSorted((a, b) => b.mtime - a.mtime);
}

// ---------- omp running outside the panel (a terminal) ----------

export interface OmpProcess {
  pid: number;
  ppid: number;
  start: number;
  args: string;
}

// omp's subcommands (`omp --help`): none of them is an interactive session
const SUB = new Set([
  'acp',
  'agents',
  'anonymize',
  'auth',
  'auth-broker',
  'auth-gateway',
  'bash',
  'bench',
  'browser-relay',
  'cleanse',
  'clip',
  'collab',
  'commit',
  'completions',
  'compress',
  'config',
  'dry-balance',
  'find',
  'gallery',
  'gc',
  'git',
  'grep',
  'help',
  'plugin',
  'update',
]);
const VALUE_FLAGS = new Set([
  '--model',
  '--smol',
  '--slow',
  '--plan',
  '--provider',
  '--api-key',
  '--profile',
  '--cwd',
  '--mode',
  '--config',
  '--add-dir',
  '-r',
  '--resume',
  '--restore',
  '--session-dir',
  '--models',
  '--tools',
  '--thinking',
  '--hook',
  '-e',
  '--extension',
  '--skills',
  '--approval-mode',
  '--max-time',
]);

/** Live interactive omp processes (with a terminal; not -p, not a subcommand, not --mode rpc/json). */
export function liveTuis(psText: string | null | undefined): OmpProcess[] {
  const out: OmpProcess[] = [];
  for (const line of (psText ?? '').split('\n')) {
    // pid ppid elapsed-seconds tty command
    const m = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line.trim());
    if (!m) continue;
    const tty = m[4] ?? '',
      args = m[5] ?? '';
    const argv0 = args.split(/\s+/)[0] ?? '';
    if (!/(^|\/)omp$/.test(argv0)) continue;
    if (!tty || tty === '??' || tty === '?' || tty === '-') continue;
    const toks = args.slice(argv0.length).trim().split(/\s+/).filter(Boolean);
    if (
      toks.some((t) => t === '-p' || t === '--print' || t === '--mode' || t.startsWith('--mode=') || t === '--export')
    )
      continue;
    let sub = '';
    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i] ?? '';
      if (VALUE_FLAGS.has(tok)) {
        i++;
        continue;
      }
      if (tok.startsWith('-')) continue;
      sub = tok;
      break;
    }
    if (SUB.has(sub)) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), start: Date.now() - Number(m[3]) * 1000, args });
  }
  return out;
}

function cwdOf(pid: number): string {
  try {
    const out = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const l = out.split('\n').find((x) => x.startsWith('n'));
    return l === undefined ? '' : l.slice(1);
  } catch {
    return '';
  }
}

function etimeSeconds(e: string): number {
  const p = e.split(/[-:]/).map(Number);
  const v = (i: number): number => p[i] ?? Number.NaN;
  if (e.includes('-')) return v(0) * 86_400 + v(1) * 3600 + v(2) * 60 + v(3);
  if (p.length === 3) return v(0) * 3600 + v(1) * 60 + v(2);
  return v(0) * 60 + v(1);
}

export interface OmpRecord {
  pid: number;
  sessionId: string;
  cwd: string;
  kind: 'interactive';
  status: string;
  name: string;
  agent: 'omp';
}

/**
 * omp sessions running outside the panel, as records in the same shape as Claude's
 * (~/.claude/sessions/<pid>.json). The session id comes from `--resume <id>` (a full id), else the
 * session omp started in the process's folder after the process began. `claimed`: the ids of the
 * panel's omp windows, never given to an outside process. A session resumed by picker or `-c` is not
 * found (guessing it by file times could name another conversation, whose process the panel would
 * then stop on a move).
 */
export function outsideRecords(
  inPanel: (pid: string) => boolean,
  { ps = null, claimed = new Set<string>() }: { ps?: string | null; claimed?: ReadonlySet<string> } = {},
): OmpRecord[] {
  let text = ps;
  if (text === null) {
    try {
      text = execFileSync('ps', ['-axo', 'pid=,ppid=,etime=,tty=,command='], { encoding: 'utf8', timeout: 5000 });
    } catch {
      return [];
    }
    text = text
      .split('\n')
      .map((l) => l.replace(/^(\s*\d+\s+\d+\s+)(\S+)/, (_whole, a: string, e: string) => a + String(etimeSeconds(e))))
      .join('\n');
  }
  // taken: the ids already given to an outside process; a guess (discover) also skips the panel's
  // own ids, an exact `--resume <id>` does not (a stopped panel window whose conversation runs in
  // a terminal is the case "elsewhere" exists for)
  const taken = new Set<string>(),
    out: OmpRecord[] = [];
  for (const t of liveTuis(text).filter((x) => !inPanel(String(x.pid)))) {
    let sid =
      /(?:--resume|-r)[\s=]+([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})\b/.exec(t.args)?.[1] ?? '';
    const cwd = (sid ? (readMeta(sessionFile(sid) ?? '')?.cwd ?? '') : '') || cwdOf(t.pid);
    if (!sid && cwd) sid = discover(cwd, t.start, new Set([...taken, ...claimed]));
    if (!sid || taken.has(sid) || !ne(sessionFile(sid))) continue;
    taken.add(sid);
    out.push({
      pid: t.pid,
      sessionId: sid,
      cwd,
      kind: 'interactive',
      status: '',
      name: path.basename(cwd || '') || 'omp session',
      agent: 'omp',
    });
  }
  return out;
}

/** omp's question for a very long paste ("╭─ Pasted 152 lines ─", Esc pastes it inline). */
export function pasteDialog(screen: string | null | undefined): boolean {
  const tail = screenLines(screen).slice(-30);
  return tail.some((l) => /╭─+ Pasted \d+ lines?\b/.test(l)) && tail.some((l) => /⎋ to paste inline/.test(l));
}
