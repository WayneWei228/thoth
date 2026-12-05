import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { type AssistantItem, type ChatItem, type ImageRef, type ToolBlock, filesOf } from './chat.ts';
import { binVersion, binVersionAsync, findBin } from './agents/bin.ts';
import * as ForkParents from './fork_parents.ts';
import { nodeSqlite } from './agents/limits.ts';
import * as Procs from './procs.ts';
import { type MenuOption, type ScreenState, styledLines } from './screen.ts';
import { ne } from './truthy.ts';

const ANSI = new RegExp(String.raw`${String.fromCodePoint(27)}\[[\d;?]*[A-Za-z]`, 'g');
const SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const shq = (s: string): string => `'${s.replaceAll("'", String.raw`'\''`)}'`;
const at0 = (lines: readonly string[], i: number): string => lines[i] ?? '';
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export const NAME = 'Antigravity';
export const INSTALL = 'brew install --cask antigravity-cli';
export const DIR_ENV = 'CC_PANEL_AGY_DIR';

const ownDir = (): string => process.env[DIR_ENV] ?? '';
export const geminiDir = (): string => ownDir() || path.join(os.homedir(), '.gemini');
export const stateDir = (): string => path.join(geminiDir(), 'antigravity-cli');
const summariesDb = (): string => path.join(stateDir(), 'conversation_summaries.db');

export function command(sid: string | null | undefined, extraArgs = '', envPrefix = ''): string {
  const dir = ownDir();
  const own = dir ? ` --gemini_dir=${shq(dir)}` : '';
  const resume = ne(sid) && SID.test(sid) ? ` --conversation ${sid}` : '';
  return `${envPrefix}agy${own}${extraArgs}${resume}`;
}

export interface Availability {
  available: boolean;
  version?: string;
  reason?: string;
}

let availCache: { t: number; v: Availability } | null = null;
function availabilityOf(bin: string | null, out: string | null): Availability {
  let v: Availability;
  if (bin === null) v = { available: false, reason: `${NAME} is not installed. Install it with: ${INSTALL}` };
  else if (out === null) v = { available: false, reason: `${NAME} was found at ${bin} but it does not run here.` };
  else v = { available: true, version: out };
  availCache = { t: Date.now(), v };
  return v;
}
export function availability(): Availability {
  if (availCache && Date.now() - availCache.t < 60_000) return availCache.v;
  const bin = findBin('agy');
  return availabilityOf(bin, bin === null ? null : binVersion(bin));
}
export async function availabilityAsync(): Promise<Availability> {
  if (availCache && Date.now() - availCache.t < 60_000) return availCache.v;
  const bin = findBin('agy');
  return availabilityOf(bin, bin === null ? null : await binVersionAsync(bin));
}

function trimmedLines(raw: readonly string[]): string[] {
  const lines = raw.map((l) => l.replace(/\s+$/, ''));
  while (lines.length > 0 && !at0(lines, lines.length - 1).trim()) lines.pop();
  return lines;
}
const screenLines = (text: string | null | undefined): string[] =>
  trimmedLines((text ?? '').replace(ANSI, '').split('\n'));

const RULE = /^─{10,}$/;
const SPINNER = /^[⠀-⣿]\s+(\S.*)$/;
const PROMPT_ROW = /^>(?: (.*))?$/;
const EMPTY_HINT = /^\? for shortcuts\b/;
const MENU_HINT = /↑\/↓ Navigate/;
const OPT = /^(\s*)(>| ) (\S.*)$/;
const NUMBERED = /^(\d+)\.\s+(.*)$/;

interface Box {
  top: number;
  bottom: number;
  rows: string[];
}

function inputBox(lines: readonly string[]): Box | null {
  for (let b = lines.length - 1; b >= Math.max(1, lines.length - 45); b--) {
    if (!RULE.test(at0(lines, b))) continue;
    let p = b - 1;
    while (p > 0 && /^ {2}\S/.test(at0(lines, p))) p--;
    const first = PROMPT_ROW.exec(at0(lines, p));
    const top = at0(lines, p - 1);
    if (!first || p < 1 || !RULE.test(top) || top.length !== at0(lines, b).length) return null;
    const rows = [first[1] ?? ''];
    for (let i = p + 1; i < b; i++) rows.push(at0(lines, i).slice(2));
    return { top: p - 1, bottom: b, rows };
  }
  return null;
}

interface Menu {
  options: MenuOption[];
  selected: number;
  question: string;
}

function menuOf(lines: readonly string[]): Menu | null {
  let hint = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 8); i--)
    if (MENU_HINT.test(at0(lines, i))) {
      hint = i;
      break;
    }
  if (hint < 0) return null;
  let end = hint - 1;
  while (end >= 0 && !at0(lines, end).trim()) end--;
  let cursor = -1;
  for (let i = end; i >= Math.max(0, end - 20); i--)
    if (OPT.exec(at0(lines, i))?.[2] === '>') {
      cursor = i;
      break;
    }
  if (cursor < 0) return null;
  const indent = (OPT.exec(at0(lines, cursor))?.[1] ?? '').length;
  const optionAt = (i: number): string | null => {
    const m = OPT.exec(at0(lines, i));
    return m !== null && (m[1] ?? '').length === indent ? (m[3] ?? '') : null;
  };
  const numbered = NUMBERED.test(optionAt(cursor) ?? '');
  const starts = (i: number): boolean => {
    const label = optionAt(i);
    return label !== null && (!numbered || NUMBERED.test(label));
  };
  const numberAt = (i: number): number => Number(NUMBERED.exec(optionAt(i) ?? '')?.[1] ?? 0);
  const wraps = (i: number): boolean => numbered && !starts(i) && at0(lines, i).trim() !== '';
  let a = cursor;
  for (let i = cursor; i >= Math.max(0, cursor - 20); i--) {
    if (starts(i)) a = i;
    else if (!wraps(i)) break;
    if (numbered && numberAt(i) === 1) break;
  }
  const options: MenuOption[] = [];
  let selected = -1;
  for (let i = a; i <= end; i++) {
    if (starts(i)) {
      const label = optionAt(i) ?? '';
      options.push({ n: options.length + 1, label: (NUMBERED.exec(label)?.[2] ?? label).trim() });
      if (i === cursor) selected = options.length;
    } else if (wraps(i)) {
      const last = options.at(-1);
      if (last) last.label = `${last.label} ${at0(lines, i).trim()}`;
    } else if (at0(lines, i).trim() !== '') break;
  }
  if (options.length < 2 || selected < 1) return null;
  const above: string[] = [];
  for (let i = a - 1; i >= Math.max(0, a - 14) && !RULE.test(at0(lines, i)); i--) above.unshift(at0(lines, i).trim());
  const text = above.filter((l) => l !== '');
  const asked = text.findLast((l) => l.endsWith('?')) ?? text.at(-1) ?? '';
  const head = text.indexOf(asked);
  const detail = RULE.test(at0(lines, a - 1 - above.length)) && head > 1 ? text.slice(1, head).join(' ') : '';
  return { options, selected, question: detail ? `${asked} (${detail})` : asked };
}

function spinnerAbove(lines: readonly string[], from: number): string {
  for (let i = from - 1; i >= Math.max(0, from - 10); i--) {
    const m = SPINNER.exec(at0(lines, i));
    if (m) return (m[1] ?? '').trim();
  }
  return '';
}

export function parseScreen(text: string | null | undefined): ScreenState {
  const lines = screenLines(text);
  const box = inputBox(lines);
  const menu = box ? null : menuOf(lines);
  const live = spinnerAbove(lines, box ? box.top : lines.length);
  let state: ScreenState['state'];
  if (menu) state = 'needs';
  else if (live) state = 'working';
  else if (box) state = 'idle';
  else state = 'starting';
  return {
    state,
    last: '',
    options: menu ? menu.options : [],
    selected: menu ? menu.selected : -1,
    question: menu ? menu.question : '',
    live: state === 'working' ? live : '',
    background: false,
    multi: false,
    onSubmit: false,
  };
}

export const forks = (screen: string | null | undefined): number =>
  (screen ?? '').match(/⎿\s+Forked conversation\./g)?.length ?? 0;

export function inputBoxText(screen: string | null | undefined): string {
  const lines = screenLines(screen);
  const box = inputBox(lines);
  if (!box) return '';
  if (EMPTY_HINT.test(at0(lines, box.bottom + 1))) return '';
  return box.rows.join(' ').trim();
}

export function draftText(screen: string | null | undefined): string {
  const styled = styledLines(screen ?? '');
  const lines = trimmedLines(styled.map((l) => l.map((c) => c.ch).join('')));
  const box = inputBox(lines);
  if (!box || EMPTY_HINT.test(at0(lines, box.bottom + 1))) return '';
  return styled
    .slice(box.top + 1, box.bottom)
    .map((l) =>
      l
        .slice(2)
        .filter((c) => !c.gray && !c.dim)
        .map((c) => c.ch)
        .join(''),
    )
    .join(' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

export interface Summary {
  sid: string;
  title: string;
  folders: string[];
  input: number;
  modified: number;
  running: boolean;
}

const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

function foldersOf(uris: string): string[] {
  let list: unknown;
  try {
    list = JSON.parse(uris);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const u of list as unknown[]) {
    if (typeof u !== 'string' || !u.startsWith('file://')) continue;
    try {
      out.push(fileURLToPath(u));
    } catch {}
  }
  return out;
}

const dbTime = (v: unknown): number => {
  const t = Date.parse(str(v).replace(' ', 'T'));
  return Number.isFinite(t) && t > 0 ? t : 0;
};

const mtimeOf = (file: string): number => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

const CLI_ROWS = `SELECT conversation_id, title, workspace_uris, status, last_user_input_time, last_modified_time
  FROM conversation_summaries WHERE app_data_dir = 'antigravity-cli' AND parent_conversation_id = ''`;

export function readSummaries(dbFile: string): Summary[] {
  if (!fs.existsSync(dbFile)) return [];
  const sqlite = nodeSqlite();
  if (!sqlite) return [];
  const uri = fs.existsSync(`${dbFile}-wal`) ? dbFile : `file:${encodeURI(dbFile)}?immutable=1`;
  let db: InstanceType<typeof sqlite.DatabaseSync> | undefined;
  try {
    db = new sqlite.DatabaseSync(uri, { readOnly: true });
    const out: Summary[] = [];
    for (const row of db.prepare(CLI_ROWS).all()) {
      const sid = str(row['conversation_id']);
      if (!SID.test(sid)) continue;
      out.push({
        sid,
        title: str(row['title']),
        folders: foldersOf(str(row['workspace_uris'])),
        input: dbTime(row['last_user_input_time']),
        modified: dbTime(row['last_modified_time']),
        running: str(row['status']).endsWith('_RUNNING'),
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

let summaryCache: { file: string; stamp: string; rows: Summary[] } | null = null;
export function summaries(): Summary[] {
  const file = summariesDb();
  const stamp = `${String(mtimeOf(file))}:${String(mtimeOf(`${file}-wal`))}`;
  if (summaryCache?.file === file && summaryCache.stamp === stamp) return summaryCache.rows;
  const rows = readSummaries(file);
  summaryCache = { file, stamp, rows };
  return rows;
}

export function recentFolders(): { folder: string; mtime: number }[] {
  const out = new Map<string, number>();
  for (const s of summaries()) {
    if (!ne(sessionFile(s.sid))) continue;
    const mtime = Math.max(s.input, s.modified);
    for (const f of s.folders) if ((out.get(f) ?? -1) < mtime) out.set(f, mtime);
  }
  return [...out].map(([folder, mtime]) => ({ folder, mtime }));
}

const inFolder = (s: Summary, want: string): boolean => s.folders.some((f) => real(f) === want);

export function discover(folder: string, sinceMs: number, claimed: ReadonlySet<string> = new Set()): string {
  const want = real(folder);
  let best: Summary | null = null;
  for (const s of summaries()) {
    if (claimed.has(s.sid) || s.input < sinceMs - 5000 || !inFolder(s, want)) continue;
    if (!best || s.input > best.input) best = s;
  }
  return best ? best.sid : '';
}

const TRANSCRIPTS = ['transcript_full.jsonl', 'transcript.jsonl'];
export function sessionFile(sid: string | null | undefined): string | null {
  if (!ne(sid) || !SID.test(sid)) return null;
  const logs = path.join(stateDir(), 'brain', sid, '.system_generated', 'logs');
  return TRANSCRIPTS.map((f) => path.join(logs, f)).find((f) => fs.existsSync(f)) ?? null;
}

export const conversationStarted = (sid: string): boolean =>
  SID.test(sid) && fs.existsSync(path.join(stateDir(), 'conversations', `${sid}.db`));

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

interface Step {
  step_index?: number;
  type?: string;
  created_at?: string;
  content?: unknown;
  thinking?: unknown;
  tool_calls?: unknown;
}

const parseStep = (line: string): Step | null => {
  if (!line.startsWith('{')) return null;
  try {
    const j: unknown = JSON.parse(line);
    return typeof j === 'object' && j !== null ? j : null;
  } catch {
    return null;
  }
};

const OPEN = '<USER_REQUEST>\n';
const CLOSE = '\n</USER_REQUEST>';
export function userRequest(content: unknown): string {
  const text = str(content);
  const a = text.indexOf(OPEN);
  if (a < 0) return text.trim();
  const b = text.lastIndexOf(CLOSE);
  return (b > a ? text.slice(a + OPEN.length, b) : text.slice(a + OPEN.length)).trim();
}

const calls = (s: Step): Record<string, unknown>[] =>
  Array.isArray(s.tool_calls) ? (s.tool_calls as unknown[]).map((c) => obj(c)) : [];

export interface AgyInfo {
  reply: string;
  prompt: string;
  title: string;
  mtime: number;
  lastMsg: number;
  final: string;
}

export function finalText(lines: readonly string[]): string {
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = parseStep(at0(lines, i));
    if (!s) continue;
    if (s.type === 'USER_INPUT' || s.type === 'GENERIC') return '';
    if (s.type !== 'PLANNER_RESPONSE') continue;
    if (calls(s).length > 0) return '';
    const text = str(s.content).trim();
    if (text) return text;
  }
  return '';
}

const infoCache = new Map<string, { mtime: number; title: string; v: AgyInfo }>();
export function info(sid: string): AgyInfo | null {
  const file = sessionFile(sid);
  if (!ne(file)) return null;
  const mtime = mtimeOf(file);
  if (!mtime) return null;
  const title = summaries().find((s) => s.sid === sid)?.title ?? '';
  const c = infoCache.get(file);
  if (c?.mtime === mtime && c.title === title) return c.v;
  let tail: string;
  try {
    ({ tail } = headTail(file, 0, TAIL_BYTES));
  } catch {
    return null;
  }
  let reply = '',
    prompt = '',
    lastMsg = 0;
  const lines = tail.split('\n');
  for (let i = lines.length - 1; i >= 0 && (!reply || !prompt); i--) {
    const s = parseStep(at0(lines, i));
    if (!s) continue;
    const flat = (t: string): string => t.replaceAll(/\s+/g, ' ').trim();
    if (s.type === 'PLANNER_RESPONSE' && !reply && !prompt) {
      reply = flat(str(s.content)).slice(0, 300);
      if (reply && !lastMsg) lastMsg = Date.parse(str(s.created_at)) || 0;
    } else if (s.type === 'USER_INPUT') {
      prompt = flat(userRequest(s.content)).slice(0, 200);
      if (prompt && !lastMsg) lastMsg = Date.parse(str(s.created_at)) || 0;
      if (prompt) break;
    }
  }
  const v: AgyInfo = { reply, prompt, title, mtime, lastMsg, final: finalText(lines) };
  infoCache.set(file, { mtime, title, v });
  return v;
}

function decoded(args: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj(args))) {
    if (typeof v !== 'string') {
      out[k] = v;
      continue;
    }
    try {
      out[k] = JSON.parse(v) as unknown;
    } catch {
      out[k] = v;
    }
  }
  return out;
}

const FILE_ARGS = ['Path', 'AbsolutePath', 'TargetFile', 'File', 'DirectoryPath'];

function toolSummary(name: string, args: unknown): { name: string; summary: string; detail?: string } {
  const a = decoded(args);
  const commandLine = str(a['CommandLine']);
  if (commandLine) {
    const summary = commandLine.replaceAll(/\s+/g, ' ').slice(0, 160);
    const detail = commandLine.trim().slice(0, 4000);
    return { name: 'Bash', summary, ...(detail !== summary ? { detail } : {}) };
  }
  const file = FILE_ARGS.map((k) => str(a[k])).find((v) => v !== '') ?? '';
  if (file) return { name, summary: file };
  const rest = Object.fromEntries(Object.entries(a).filter(([k]) => k !== 'toolSummary'));
  const summary = str(a['toolSummary']) || JSON.stringify(rest);
  return { name, summary: summary.replaceAll(/\s+/g, ' ').slice(0, 160) };
}

const STAMP = /^(Created|Completed) At: \S+$/;
function toolOutput(content: unknown): string {
  const lines = str(content).split('\n');
  let i = 0;
  while (i < lines.length && STAMP.test(at0(lines, i))) i++;
  return lines.slice(i).join('\n').trim();
}

const hide = (o: object, k: string, v: unknown): void => {
  Object.defineProperty(o, k, { value: v, enumerable: false, writable: true });
};

const stepNumber = (index: unknown): number | null =>
  typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < 1e9 ? index : null;

function stepId(index: unknown, lineNo: number, seen: Set<number>, prefix: string): string {
  const n = stepNumber(index);
  if (n === null || seen.has(n)) return `${prefix}n${String(lineNo)}`;
  seen.add(n);
  return `${prefix}s${String(n)}`;
}

function parseAll(jsonl: string | null | undefined, prefix = ''): ChatItem[] {
  const items: ChatItem[] = [];
  let current: AssistantItem | null = null;
  let waiting: ToolBlock[] = [];
  const open = (): AssistantItem | null => current;
  const seen = new Set<number>();
  for (const [lineNo, line] of (jsonl ?? '').split('\n').entries()) {
    const s = parseStep(line);
    if (!s) continue;
    const ts = str(s.created_at) || undefined;
    const id = stepId(s.step_index, lineNo, seen, prefix);
    const asst = (): AssistantItem => {
      current ??= ((): AssistantItem => {
        const a: AssistantItem = { id, role: 'assistant', ts, endTs: ts, blocks: [] };
        items.push(a);
        return a;
      })();
      current.endTs = ts;
      return current;
    };
    if (s.type === 'USER_INPUT') {
      for (const t of waiting) t.status = 'error';
      waiting = [];
      current = null;
      const text = userRequest(s.content);
      const images: ImageRef[] = [];
      if (text) items.push({ id, role: 'user', ts, text, images, files: filesOf(text, images) });
    } else if (s.type === 'PLANNER_RESPONSE') {
      const thinking = str(s.thinking).trim();
      if (thinking) {
        const a = asst();
        a.blocks.push({ type: 'thinking', text: thinking, seconds: null, key: `${a.id}:${String(a.blocks.length)}` });
      }
      const text = str(s.content).trim();
      if (text) asst().blocks.push({ type: 'text', text });
      for (const [n, c] of calls(s).entries()) {
        const { name, summary, detail } = toolSummary(str(c['name']) || 'tool', c['args']);
        const t: ToolBlock = {
          type: 'tool',
          id: `${id}:${String(n)}`,
          name,
          summary,
          status: 'running',
          result: '',
          images: [],
        };
        if (ne(detail)) t.detail = detail;
        waiting.push(t);
        asst().blocks.push(t);
      }
    } else if (s.type === 'GENERIC') {
      const t = waiting.shift();
      if (!t) continue;
      const out = toolOutput(s.content);
      t.status = 'done';
      t.result = out.slice(0, 2000);
      if (out.length > 2000) t.resultLines = out.split('\n').length;
      hide(t, 'fullResult', out.slice(0, 256 * 1024));
      const item = open();
      if (item) item.endTs = ts;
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
  return out;
}

export function parseSession(jsonl: string | null | undefined, { limit = 200 }: { limit?: number } = {}): ChatItem[] {
  return parseAll(jsonl).slice(-limit);
}

const ITEM_ID = /^p{0,8}[ns]\d{1,9}$/;
const TOOL_ID = /^p{0,8}[ns]\d{1,9}:\d{1,4}$/;
export const isItemId = (id: string): boolean => ITEM_ID.test(id);
export const isToolId = (id: string): boolean => TOOL_ID.test(id);

const MAX_FORK_DEPTH = 8;

function firstStep(jsonl: string): number | null {
  for (const line of jsonl.split('\n')) {
    const n = stepNumber(parseStep(line)?.step_index);
    if (n !== null) return n;
  }
  return null;
}

function stepsBefore(jsonl: string, cut: number): string {
  const out: string[] = [];
  for (const line of jsonl.split('\n')) {
    const n = stepNumber(parseStep(line)?.step_index);
    if (n !== null && n >= cut) break;
    out.push(line);
  }
  return out.join('\n');
}

export function nextStep(sid: string): number {
  const file = sessionFile(sid);
  if (!ne(file)) return 0;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return 0;
  }
  let next = 0;
  for (const line of text.split('\n')) {
    const n = stepNumber(parseStep(line)?.step_index);
    if (n !== null && n >= next) next = n + 1;
  }
  return next;
}

function forkKey(sid: string, depth = 0): string {
  const p = depth < MAX_FORK_DEPTH ? ForkParents.parentOf(sid) : null;
  if (!p) return '';
  const file = sessionFile(p.parent);
  return `${ForkParents.mark(p)}:${String(ne(file) ? mtimeOf(file) : 0)}:${forkKey(p.parent, depth + 1)}`;
}

const sourceCache = new Map<string, ChatItem[]>();
function forkSource(sid: string, own: string, depth: number): ChatItem[] {
  const point = depth < MAX_FORK_DEPTH ? ForkParents.parentOf(sid) : null;
  if (!point) return [];
  const file = sessionFile(point.parent);
  if (!ne(file)) return [];
  const cut = firstStep(own) ?? point.upTo;
  let key: string;
  let text: string;
  try {
    const st = fs.statSync(file);
    key = `${file}:${String(st.mtimeMs)}:${String(st.size)}:${String(cut)}:${String(depth)}:${forkKey(point.parent, depth + 1)}`;
    const hit = sourceCache.get(key);
    if (hit) return hit;
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const items = stitched(point.parent, stepsBefore(text, cut), depth + 1);
  sourceCache.set(key, items);
  for (const k of sourceCache.keys()) {
    if (sourceCache.size <= 8) break;
    sourceCache.delete(k);
  }
  return items;
}

function stitched(sid: string, jsonl: string, depth = 0): ChatItem[] {
  return [...forkSource(sid, jsonl, depth), ...parseAll(jsonl, 'p'.repeat(depth))];
}

const sidOfFile = (file: string): string => path.basename(path.resolve(file, '..', '..', '..'));

const parsedCache = new Map<string, { stamp: string; items: ChatItem[] }>();
function remember(file: string, stamp: string, items: ChatItem[]): ChatItem[] {
  parsedCache.delete(file);
  parsedCache.set(file, { stamp, items });
  for (const k of parsedCache.keys()) {
    if (parsedCache.size <= 2) break;
    parsedCache.delete(k);
  }
  return items;
}

async function allItems(file: string): Promise<ChatItem[]> {
  const { mtimeMs, size } = await fs.promises.stat(file);
  const sid = sidOfFile(file);
  const stamp = `${String(mtimeMs)}:${String(size)}:${forkKey(sid)}`;
  const c = parsedCache.get(file);
  if (c?.stamp === stamp) return c.items;
  return remember(file, stamp, stitched(sid, await fs.promises.readFile(file, 'utf8')));
}

export async function itemsBefore(
  file: string,
  beforeId: string,
  count: number,
): Promise<{ items: ChatItem[]; more: boolean }> {
  const all = await allItems(file);
  const k = all.findIndex((it) => it.id === beforeId);
  if (k < 0) return { items: [], more: false };
  const start = Math.max(0, k - count);
  return { items: all.slice(start, k), more: start > 0 };
}

export async function toolIn(file: string, toolId: string): Promise<ToolBlock | null> {
  for (const it of await allItems(file)) {
    if (it.role !== 'assistant') continue;
    for (const b of it.blocks) if (b.type === 'tool' && b.id === toolId) return b;
  }
  return null;
}

export interface AgyChat {
  sid: string;
  mtime: number;
  items: ChatItem[];
  more: boolean;
}

const chatCache = new Map<string, { mtime: number; v: AgyChat }>();
export function chat(sid: string | null | undefined, limit = 300): AgyChat {
  const id = sid ?? '';
  const file = sessionFile(sid);
  const mtime = ne(file) ? mtimeOf(file) : 0;
  if (!ne(file) || !mtime) return { sid: id, mtime: 0, items: [], more: false };
  const key = `${file}:${String(limit)}:${forkKey(id)}`;
  const c = chatCache.get(key);
  if (c?.mtime === mtime) return c.v;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { sid: id, mtime: 0, items: [], more: false };
  }
  const all = stitched(id, text);
  const v = { sid: id, mtime, items: all.slice(-limit), more: all.length > limit };
  chatCache.set(key, { mtime, v });
  return v;
}

export interface HistoryEntry {
  sid: string;
  mtime: number;
  title: string;
  first: string;
  agent: 'agy';
}

function firstRequest(head: string): string {
  for (const line of head.split('\n')) {
    const s = parseStep(line);
    if (s?.type !== 'USER_INPUT') continue;
    const t = userRequest(s.content).replaceAll(/\s+/g, ' ').trim();
    if (t) return t.slice(0, 140);
  }
  return '';
}

export function history(folder: string, max = 25): HistoryEntry[] {
  const want = real(folder);
  const out: HistoryEntry[] = [];
  const rows = summaries()
    .filter((s) => inFolder(s, want))
    .toSorted((a, b) => b.modified - a.modified);
  for (const s of rows) {
    const file = sessionFile(s.sid);
    if (!ne(file)) continue;
    let first: string;
    try {
      first = firstRequest(headTail(file, HEAD_BYTES, 0).head);
    } catch {
      continue;
    }
    if (!first) continue;
    out.push({ sid: s.sid, mtime: mtimeOf(file) || s.modified, title: s.title, first, agent: 'agy' });
    if (out.length >= max) break;
  }
  return out.toSorted((a, b) => b.mtime - a.mtime);
}

export interface AgyProcess {
  pid: number;
  ppid: number;
  start: number;
  args: string;
  continued: boolean;
}

const SUB = new Set([
  'acp',
  'agent',
  'agents',
  'changelog',
  'conversations',
  'help',
  'install',
  'mcp',
  'mic-serve',
  'models',
  'plugin',
  'plugins',
  'remote-control',
  'update',
]);
const VALUE_FLAGS = new Set([
  '--add-dir',
  '--agent',
  '--conversation',
  '--effort',
  '-i',
  '--input-format',
  '--json-schema',
  '--log-file',
  '--mode',
  '--model',
  '--output-format',
  '--print-timeout',
  '--project',
  '--prompt-interactive',
  '-r',
  '--resume',
  '--settings',
]);
const PRINT_FLAGS = new Set(['-p', '--print', '--prompt']);
const CONTINUE_FLAGS = new Set(['-c', '--continue']);
const flagName = (tok: string): string => tok.split('=', 1)[0] ?? tok;

export function liveTuis(psText: string | null | undefined): AgyProcess[] {
  const out: AgyProcess[] = [];
  for (const line of (psText ?? '').split('\n')) {
    const m = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line.trim());
    if (!m) continue;
    const tty = m[4] ?? '',
      args = m[5] ?? '';
    const argv0 = args.split(/\s+/)[0] ?? '';
    if (!/(^|\/)(agy|antigravity)$/.test(argv0)) continue;
    if (!tty || tty === '??' || tty === '?' || tty === '-') continue;
    const toks = args.slice(argv0.length).trim().split(/\s+/).filter(Boolean);
    if (toks.some((t) => PRINT_FLAGS.has(flagName(t)))) continue;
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
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      start: Date.now() - Number(m[3]) * 1000,
      args,
      continued: toks.some((t) => CONTINUE_FLAGS.has(t)),
    });
  }
  return out;
}

export interface AgyRecord {
  pid: number;
  sessionId: string;
  cwd: string;
  kind: 'interactive';
  status: string;
  name: string;
  agent: 'agy';
}

const RESUMED = /(?:--conversation|--resume|-r)[\s=]+([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})\b/;

export function outsideRecords(
  inPanel: (pid: string) => boolean,
  {
    ps = null,
    claimed = new Set<string>(),
    cwdOf = Procs.cwdOf,
  }: { ps?: string | null; claimed?: ReadonlySet<string>; cwdOf?: (pid: number) => string } = {},
): AgyRecord[] {
  const text = ps ?? Procs.psText(Procs.procTableSync());
  const taken = new Set<string>(),
    out: AgyRecord[] = [];
  for (const t of liveTuis(text).filter((x) => !inPanel(String(x.pid)))) {
    let sid = RESUMED.exec(t.args)?.[1] ?? '';
    const cwd = cwdOf(t.pid) || (sid ? (summaries().find((s) => s.sid === sid)?.folders[0] ?? '') : '');
    if (!sid && cwd) sid = discover(cwd, t.continued ? 0 : t.start, new Set([...taken, ...claimed]));
    if (!sid || taken.has(sid) || !ne(sessionFile(sid))) continue;
    taken.add(sid);
    out.push({
      pid: t.pid,
      sessionId: sid,
      cwd,
      kind: 'interactive',
      status: '',
      name: path.basename(cwd || '') || 'agy session',
      agent: 'agy',
    });
  }
  return out;
}
