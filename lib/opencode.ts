import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { AssistantItem, ChatItem, ImageRef, ToolBlock } from './chat.ts';
import type { BrainFiles } from './claude_args.ts';
import { binVersion, binVersionAsync, findBin } from './agents/bin.ts';
import { nodeSqlite } from './agents/limits.ts';
import * as Procs from './procs.ts';
import type { MenuOption, ScreenState } from './screen.ts';
import { OPENCODE_SID } from './sid.ts';
import { ne } from './truthy.ts';

export const NAME = 'OpenCode';
export const INSTALL = 'brew install sst/tap/opencode';
export const PLUGIN = path.join(import.meta.dirname, 'opencode_plugin.ts');

const ESC = String.fromCodePoint(27);
const ANSI = new RegExp(String.raw`${ESC}\[[\d;:?]*[A-Za-z]`, 'g');
const at0 = (lines: readonly string[], i: number): string => lines[i] ?? '';
const shq = (s: string): string => `'${s.replaceAll("'", String.raw`'\''`)}'`;
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export const isSid = (s: unknown): s is string => typeof s === 'string' && OPENCODE_SID.test(s);

export const dataDir = (env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string =>
  path.join(ne(env['XDG_DATA_HOME']) ? env['XDG_DATA_HOME'] : path.join(home, '.local', 'share'), 'opencode');
export const dbFile = (): string => path.join(dataDir(), 'opencode.db');

interface McpServer {
  command?: unknown;
  args?: unknown;
  env?: unknown;
}

export function brainMcp(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try {
    const servers = obj(obj(JSON.parse(text))['mcpServers']);
    for (const [name, raw] of Object.entries(servers)) {
      const s = obj(raw) as McpServer;
      if (!/^[\w-]+$/.test(name) || typeof s.command !== 'string' || !s.command) continue;
      const args = Array.isArray(s.args) ? s.args.filter((a): a is string => typeof a === 'string') : [];
      const environment = Object.fromEntries(
        Object.entries(obj(s.env)).filter((kv): kv is [string, string] => typeof kv[1] === 'string'),
      );
      out[name] = {
        type: 'local',
        command: [s.command, ...args],
        enabled: true,
        ...(Object.keys(environment).length > 0 ? { environment } : {}),
      };
    }
  } catch {}
  return out;
}

export function configContent(brain: BrainFiles | null | undefined, plugin: string = PLUGIN): string {
  const config: Record<string, unknown> = { plugin: [pathToFileURL(plugin).href] };
  if (brain) {
    let text = '';
    try {
      text = fs.readFileSync(brain.mcp, 'utf8');
    } catch {}
    const mcp = brainMcp(text);
    if (Object.keys(mcp).length > 0) config['mcp'] = mcp;
  }
  return JSON.stringify(config);
}

export function command(
  sid: string | null | undefined,
  brain: BrainFiles | null | undefined,
  hookUrl = '',
  o: { fork?: boolean; plugin?: string } = {},
): string {
  const envs = [`OPENCODE_CONFIG_CONTENT=${shq(configContent(brain, o.plugin))}`];
  if (hookUrl) envs.push(`THOTH_HOOK_URL=${shq(hookUrl)}`);
  if (brain) envs.push(`THOTH_BRAIN_SETTINGS=${shq(brain.settings)}`);
  const resume = isSid(sid) ? ` --session ${sid}${o.fork === true ? ' --fork' : ''}` : '';
  return `env ${envs.join(' ')} opencode${resume}`;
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
  const bin = findBin('opencode');
  return availabilityOf(bin, bin === null ? null : binVersion(bin));
}
export async function availabilityAsync(): Promise<Availability> {
  if (availCache && Date.now() - availCache.t < 60_000) return availCache.v;
  const bin = findBin('opencode');
  return availabilityOf(bin, bin === null ? null : await binVersionAsync(bin));
}

function screenLines(text: string | null | undefined): string[] {
  const lines = (text ?? '')
    .replace(ANSI, '')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''));
  while (lines.length > 0 && !at0(lines, lines.length - 1).trim()) lines.pop();
  return lines;
}

const BAR = /^\s*┃/;
const unbar = (l: string): string => l.replace(/^\s*┃ ?/, '').replace(/\s*┃\s*$/, '');
const BOX_END = /^\s*╹▀{10,}/;
const FRAMED = /^\s*┃.*\S.*┃\s*$/;
const MENU_HINT = /\s{2,}(?:ctrl\+f|⇆|enter\b).*$/;
const MENU_TITLE = /^△\s+(.+?)\s*$/;
const WORKING = /\besc (?:again to )?interrupt\b/;
const SPINNER = /^\s*[⠀-⣿]\s+(\S.*)$/;

interface MenuRead {
  options: MenuOption[];
  question: string;
  row: number;
}

const buttonsOf = (line: string): string[] =>
  unbar(line)
    .replace(MENU_HINT, '')
    .trim()
    .split(/\s{2,}/)
    .filter((l) => l !== '');

function menuOf(lines: readonly string[]): MenuRead | null {
  let title = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
    if (BAR.test(at0(lines, i)) && MENU_TITLE.test(unbar(at0(lines, i)).trim())) {
      title = i;
      break;
    }
  }
  if (title < 0) return null;
  let row = -1;
  for (let i = lines.length - 1; i > title; i--) {
    if (!BAR.test(at0(lines, i))) return null;
    if (unbar(at0(lines, i)).trim() === '') continue;
    row = i;
    break;
  }
  if (row < 0) return null;
  const labels = buttonsOf(at0(lines, row));
  if (labels.length < 2) return null;
  const head = MENU_TITLE.exec(unbar(at0(lines, title)).trim())?.[1] ?? '';
  const detail = lines
    .slice(title + 1, row)
    .map((l) => unbar(l).trim())
    .find((l) => l !== '');
  const question = detail === undefined ? head : `${head}: ${detail.replace(/^[←→$#]\s*/, '')}`;
  return { options: labels.map((label, i) => ({ n: i + 1, label })), question, row };
}

const SGR = new RegExp(String.raw`${ESC}\[([\d;:]*)m`, 'g');

export function backgroundOf(params: string, bg: string): string {
  const p = params === '' ? ['0'] : params.split(/[;:]/);
  let out = bg;
  for (let i = 0; i < p.length; i++) {
    const v = p[i] ?? '';
    if (v === '0' || v === '49') out = '';
    else if (v === '48' && p[i + 1] === '5') {
      out = `5;${p[i + 2] ?? ''}`;
      i += 2;
    } else if (v === '48' && p[i + 1] === '2') {
      out = `2;${p.slice(i + 2, i + 5).join(';')}`;
      i += 4;
    } else if (/^4[0-7]$|^10[0-7]$/.test(v)) out = v;
    else if (v === '38') i += p[i + 1] === '5' ? 2 : p[i + 1] === '2' ? 4 : 0;
  }
  return out;
}

export function selectedIn(rowText: string, labels: readonly string[]): number {
  const runs: { bg: string; text: string }[] = [];
  let bg = '';
  let at = 0;
  SGR.lastIndex = 0;
  for (let m = SGR.exec(rowText); m !== null; m = SGR.exec(rowText)) {
    runs.push({ bg, text: rowText.slice(at, m.index).replace(ANSI, '') });
    bg = backgroundOf(m[1] ?? '', bg);
    at = m.index + m[0].length;
  }
  runs.push({ bg, text: rowText.slice(at).replace(ANSI, '') });
  const merged: { bg: string; text: string }[] = [];
  for (const r of runs) {
    const last = merged.at(-1);
    if (last?.bg === r.bg) last.text += r.text;
    else merged.push({ ...r });
  }
  const count = new Map<string, number>();
  for (const r of merged) for (const l of labels) if (r.text.includes(l)) count.set(r.bg, (count.get(r.bg) ?? 0) + 1);
  for (const r of merged) {
    if (count.get(r.bg) !== 1) continue;
    const hit = labels.findIndex((l) => r.text.trim() === l);
    if (hit >= 0) return hit + 1;
  }
  return -1;
}

const styledRow = (text: string, row: number): string => text.split('\n')[row] ?? '';

export function parseScreen(text: string | null | undefined): ScreenState {
  const lines = screenLines(text);
  const menu = menuOf(lines);
  const tail = lines.slice(-4);
  const working = menu === null && tail.some((l) => WORKING.test(l));
  let live = '';
  if (working) {
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
      const m = SPINNER.exec(unbar(at0(lines, i)));
      if (m) {
        live = (m[1] ?? '').trim();
        break;
      }
    }
  }
  const styled = (text ?? '').includes(ESC);
  const selected =
    menu === null
      ? -1
      : styled
        ? selectedIn(
            styledRow(text ?? '', menu.row),
            menu.options.map((o) => o.label),
          )
        : -1;
  const boxed = lines.some((l) => BOX_END.test(l));
  let state: ScreenState['state'];
  if (menu) state = 'needs';
  else if (working) state = 'working';
  else if (boxed) state = 'idle';
  else state = 'starting';
  return {
    state,
    last: '',
    options: menu ? menu.options : [],
    selected,
    question: menu ? menu.question : '',
    live: state === 'working' ? live : '',
    background: false,
    multi: false,
    onSubmit: false,
  };
}

const PLACEHOLDER = /^Ask anything… ".*"$/;
const PASTED = /\[Pasted ~(\d+) lines?\]/g;

export function inputBoxText(screen: string | null | undefined): string {
  const lines = screenLines(screen);
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (BOX_END.test(at0(lines, i))) {
      end = i;
      break;
    }
  }
  if (end < 3) return '';
  const box: string[] = [];
  for (let i = end - 3; i >= 0 && BAR.test(at0(lines, i)) && !FRAMED.test(at0(lines, i)); i--)
    box.unshift(unbar(at0(lines, i)));
  box.shift();
  let from = 0;
  for (let i = 1; i < box.length; i++) if (!at0(box, i).trim() && !at0(box, i - 1).trim()) from = i + 1;
  const text = box
    .slice(from)
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .join(' ')
    .trim();
  if (PLACEHOLDER.test(text)) return '';
  return text.replaceAll(PASTED, (_m, n: string) => `[Pasted text #1 +${n} lines]`);
}

type Sqlite = NonNullable<ReturnType<typeof nodeSqlite>>;
type Db = InstanceType<Sqlite['DatabaseSync']>;
type Row = Record<string, unknown>;

export function query<T>(file: string, read: (db: Db) => T, fallback: T): T {
  if (!fs.existsSync(file)) return fallback;
  const sqlite = nodeSqlite();
  if (!sqlite) return fallback;
  let db: Db | undefined;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    return read(db);
  } catch {
    return fallback;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

const mtimeOf = (file: string): number => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};
const stampOf = (file: string): string => `${String(mtimeOf(file))}:${String(mtimeOf(`${file}-wal`))}`;

const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

export interface SessionRow {
  id: string;
  directory: string;
  title: string;
  parent: string;
  created: number;
  updated: number;
  model: string;
}

const DEFAULT_TITLE = /^New session - \d{4}-\d\d-\d\dT[\d:.]+Z$/;
const titleOf = (t: string): string => (DEFAULT_TITLE.test(t) ? '' : t);

const toSession = (r: Row): SessionRow => ({
  id: str(r['id']),
  directory: str(r['directory']),
  title: titleOf(str(r['title'])),
  parent: str(r['parent_id']),
  created: num(r['time_created']),
  updated: num(r['time_updated']),
  model: str(obj(parseJson(str(r['model'])))['id']),
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

const SESSION_COLS = 'id, directory, title, parent_id, time_created, time_updated, model';

let listCache: { file: string; stamp: string; rows: SessionRow[] } | null = null;
export function sessions(file: string = dbFile()): SessionRow[] {
  const stamp = stampOf(file);
  if (listCache?.file === file && listCache.stamp === stamp) return listCache.rows;
  const rows = query(
    file,
    (db) =>
      db
        .prepare(
          `SELECT ${SESSION_COLS} FROM session WHERE time_archived IS NULL AND EXISTS (SELECT 1 FROM message m WHERE m.session_id = session.id) ORDER BY time_updated DESC LIMIT 2000`,
        )
        .all()
        .map((r) => toSession(r as Row))
        .filter((s) => isSid(s.id)),
    [],
  );
  listCache = { file, stamp, rows };
  return rows;
}

export const session = (sid: string, file: string = dbFile()): SessionRow | null =>
  sessions(file).find((s) => s.id === sid) ?? null;

export function sessionFile(sid: string | null | undefined, file: string = dbFile()): string | null {
  return isSid(sid) && session(sid, file) ? file : null;
}

export const conversationStarted = (sid: string): boolean => sessionFile(sid) !== null;

export interface Message {
  id: string;
  role: string;
  created: number;
  completed: number;
  error: string;
  parts: Row[];
}

export function sessionStamp(sid: string, file: string = dbFile()): string {
  if (!isSid(sid)) return '';
  return query(
    file,
    (db) => {
      const r = db
        .prepare(
          "SELECT (SELECT max(time_updated) FROM message WHERE session_id = ?) AS m, (SELECT max(time_updated) FROM part WHERE session_id = ?) AS p, (SELECT count(*) || ':' || coalesce(sum(length(data)), 0) FROM part WHERE session_id = ?) AS n",
        )
        .get(sid, sid, sid);
      return r ? `${String(num(r['m']))}:${String(num(r['p']))}:${str(r['n'])}` : '';
    },
    '',
  );
}

export function messages(sid: string, file: string = dbFile(), last = 100_000): Message[] {
  if (!isSid(sid)) return [];
  return query(
    file,
    (db) => {
      const out: Message[] = [];
      const byId = new Map<string, Message>();
      const rows = db
        .prepare(
          'SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created DESC, id DESC LIMIT ?',
        )
        .all(sid, last)
        .toReversed();
      for (const r of rows) {
        const d = obj(parseJson(str(r['data'])));
        const time = obj(d['time']);
        const m: Message = {
          id: str(r['id']),
          role: str(d['role']),
          created: num(time['created']) || num(r['time_created']),
          completed: num(time['completed']),
          error: str(obj(obj(d['error'])['data'])['message']) || str(obj(d['error'])['name']),
          parts: [],
        };
        out.push(m);
        byId.set(m.id, m);
      }
      const first = rows[0];
      const from = first === undefined ? '' : str(first['id']);
      for (const r of db
        .prepare('SELECT message_id, data FROM part WHERE session_id = ? AND message_id >= ? ORDER BY message_id, id')
        .all(sid, from)) {
        byId.get(str(r['message_id']))?.parts.push(obj(parseJson(str(r['data']))));
      }
      return out;
    },
    [],
  );
}

const typedText = (m: Message): string =>
  m.parts
    .filter((p) => p['type'] === 'text' && p['synthetic'] !== true && p['ignored'] !== true)
    .map((p) => str(p['text']))
    .join('\n')
    .trim();
const replyText = (m: Message): string =>
  m.parts
    .filter((p) => p['type'] === 'text' && p['synthetic'] !== true)
    .map((p) => str(p['text']))
    .join('\n')
    .trim();
const flat = (s: string): string => s.replaceAll(/\s+/g, ' ').trim();

export interface Info {
  reply: string;
  prompt: string;
  title: string;
  mtime: number;
  lastMsg: number;
  busy: boolean;
  model?: string;
}

const infoCache = new Map<string, { fileStamp: string; stamp: string; v: Info | null }>();
export function info(sid: string, file: string = dbFile()): Info | null {
  const fileStamp = stampOf(file);
  const key = `${file}\0${sid}`;
  const hit = infoCache.get(key);
  if (hit?.fileStamp === fileStamp) return hit.v;
  const row = session(sid, file);
  const stamp = row ? `${String(row.updated)}:${sessionStamp(sid, file)}` : '';
  if (hit?.stamp === stamp) {
    infoCache.set(key, { ...hit, fileStamp });
    return hit.v;
  }
  let v: Info | null = null;
  if (row) {
    const ms = messages(sid, file, 40);
    let reply = '',
      prompt = '',
      lastMsg = 0;
    for (const m of ms.toReversed()) {
      if (m.role === 'assistant' && !reply) {
        reply = flat(replyText(m)).slice(0, 300);
        if (reply && !lastMsg) lastMsg = m.completed || m.created;
      }
      if (m.role === 'user' && !prompt) {
        prompt = flat(typedText(m)).slice(0, 200);
        if (prompt && !lastMsg) lastMsg = m.created;
      }
      if (reply && prompt) break;
    }
    const last = ms.at(-1);
    const busy = last !== undefined && (last.role === 'user' || (last.completed === 0 && last.error === ''));
    v = {
      reply,
      prompt,
      title: row.title,
      mtime: row.updated,
      lastMsg,
      busy,
      ...(row.model ? { model: row.model } : {}),
    };
  }
  infoCache.set(key, { fileStamp, stamp, v });
  return v;
}

const TOOL_NAMES: Record<string, string> = {
  bash: 'Bash',
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  glob: 'Glob',
  grep: 'Grep',
  list: 'LS',
  webfetch: 'WebFetch',
  todowrite: 'TodoWrite',
  task: 'Task',
};

function toolOf(p: Row): ToolBlock {
  const tool = str(p['tool']);
  const st = obj(p['state']);
  const input = obj(st['input']);
  const command = str(input['command']);
  const file = str(input['filePath']) || str(input['path']);
  const name = TOOL_NAMES[tool] ?? tool;
  let summary = str(st['title']) || command || file || flat(JSON.stringify(input));
  summary = flat(summary).slice(0, 160);
  const status = str(st['status']);
  const out = str(st['output']) || str(st['error']);
  const t: ToolBlock = {
    type: 'tool',
    id: str(p['callID']) || undefined,
    name,
    summary,
    status: status === 'completed' ? 'done' : status === 'error' ? 'error' : 'running',
    result: out.slice(0, 2000),
    images: [],
  };
  if (command && command.trim() !== summary) t.detail = command.trim().slice(0, 4000);
  if (out.length > 2000) t.fullResult = out.slice(0, 256 * 1024);
  return t;
}

const iso = (ms: number): string | undefined => (ms > 0 ? new Date(ms).toISOString() : undefined);

export function parseMessages(ms: readonly Message[], cwd = '', limit = 300): ChatItem[] {
  const items: ChatItem[] = [];
  let current: AssistantItem | null = null;
  let turnStart = 0;
  for (const m of ms) {
    if (m.role === 'user') {
      const text = typedText(m);
      const images: ImageRef[] = m.parts
        .filter((p) => p['type'] === 'file' && str(p['mime']).startsWith('image/') && str(p['url']).startsWith('data:'))
        .map((p) => ({ src: str(p['url']) }));
      if (!text && images.length === 0) continue;
      items.push({ id: m.id, role: 'user', ts: iso(m.created), text, images, files: [] });
      current = null;
      turnStart = m.created;
      continue;
    }
    if (m.role !== 'assistant') continue;
    if (!current) {
      current = { id: m.id, role: 'assistant', ts: iso(m.created), endTs: iso(m.created), blocks: [] };
      if (cwd) current.cwd = cwd;
      items.push(current);
    }
    const a: AssistantItem = current;
    a.endTs = iso(m.completed || m.created);
    for (const p of m.parts) {
      const type = str(p['type']);
      if (type === 'text' && p['synthetic'] !== true && str(p['text']).trim())
        a.blocks.push({ type: 'text', text: str(p['text']).trim() });
      else if (type === 'reasoning' && str(p['text']).trim()) {
        const time = obj(p['time']);
        const secs = num(time['end']) > num(time['start']) ? (num(time['end']) - num(time['start'])) / 1000 : null;
        a.blocks.push({
          type: 'thinking',
          text: str(p['text']).trim(),
          seconds: secs === null ? null : Math.round(secs),
          key: `${a.id}:${String(a.blocks.length)}`,
        });
      } else if (type === 'tool') a.blocks.push(toolOf(p));
    }
    if (m.error) a.blocks.push({ type: 'text', text: `Error: ${m.error}` });
    if (m.completed > 0 && turnStart > 0) {
      const secs = Math.round((m.completed - turnStart) / 1000);
      if (secs > 0) a.turnSeconds = secs;
    }
  }
  const out = items.filter((it) => it.role === 'user' || it.blocks.length > 0);
  for (const [i, it] of out.entries()) {
    if (it.role === 'user') continue;
    const next = out[i + 1];
    it.endsTurn = !next || next.role === 'user';
    if (!it.endsTurn) delete it.turnSeconds;
  }
  return out.slice(-limit);
}

export interface Chat {
  sid: string;
  mtime: number;
  items: ChatItem[];
}

const chatCache = new Map<string, { fileStamp: string; stamp: string; v: Chat }>();
export function chat(sid: string | null | undefined, limit = 300, file: string = dbFile()): Chat {
  const id = sid ?? '';
  const fileStamp = stampOf(file);
  const key = `${file}\0${id}\0${String(limit)}`;
  const hit = chatCache.get(key);
  if (hit?.fileStamp === fileStamp) return hit.v;
  const row = isSid(id) ? session(id, file) : null;
  if (!row) return { sid: id, mtime: 0, items: [] };
  const stamp = `${String(row.updated)}:${sessionStamp(id, file)}`;
  if (hit?.stamp === stamp) {
    chatCache.set(key, { ...hit, fileStamp });
    return hit.v;
  }
  const v = { sid: id, mtime: row.updated, items: parseMessages(messages(id, file, limit * 4), row.directory, limit) };
  chatCache.set(key, { fileStamp, stamp, v });
  return v;
}

export interface HistoryEntry {
  sid: string;
  mtime: number;
  title: string;
  first: string;
  agent: 'opencode';
}

function firstPrompt(sid: string, file: string): string {
  return query(
    file,
    (db) => {
      for (const r of db
        .prepare(
          "SELECT p.data FROM part p JOIN message m ON m.id = p.message_id WHERE p.session_id = ? AND json_extract(m.data, '$.role') = 'user' ORDER BY m.time_created, p.id LIMIT 20",
        )
        .all(sid)) {
        const d = obj(parseJson(str(r['data'])));
        if (d['type'] === 'text' && d['synthetic'] !== true && str(d['text']).trim())
          return flat(str(d['text'])).slice(0, 140);
      }
      return '';
    },
    '',
  );
}

export function history(folder: string, max = 25, file: string = dbFile()): HistoryEntry[] {
  const want = real(folder);
  const out: HistoryEntry[] = [];
  for (const s of sessions(file)) {
    if (s.parent || real(s.directory) !== want) continue;
    const first = firstPrompt(s.id, file);
    if (!first) continue;
    out.push({ sid: s.id, mtime: s.updated, title: s.title, first, agent: 'opencode' });
    if (out.length >= max) break;
  }
  return out;
}

export function recentFolders(file: string = dbFile()): { folder: string; mtime: number }[] {
  const out = new Map<string, number>();
  for (const s of sessions(file)) {
    if (s.parent || !s.directory) continue;
    out.set(s.directory, Math.max(out.get(s.directory) ?? 0, s.updated));
  }
  return [...out].map(([folder, mtime]) => ({ folder, mtime })).toSorted((a, b) => b.mtime - a.mtime);
}

export function discover(
  folder: string,
  sinceMs: number,
  claimed: ReadonlySet<string> = new Set(),
  file: string = dbFile(),
): string {
  const want = real(folder);
  let best: SessionRow | null = null;
  for (const s of sessions(file)) {
    if (s.parent || claimed.has(s.id) || s.created < sinceMs - 5000 || real(s.directory) !== want) continue;
    if (!best || s.created < best.created) best = s;
  }
  return best ? best.id : '';
}

export function newest(
  folder: string,
  sinceMs: number,
  file: string = dbFile(),
  skip: ReadonlySet<string> = new Set(),
): string {
  const want = real(folder);
  for (const s of sessions(file)) {
    if (s.parent || skip.has(s.id) || real(s.directory) !== want) continue;
    if (s.updated >= sinceMs - 5000) return s.id;
  }
  return '';
}

export interface Process {
  pid: number;
  ppid: number;
  start: number;
  args: string;
}

const SUB = new Set([
  'completion',
  'acp',
  'mcp',
  'attach',
  'run',
  'debug',
  'providers',
  'auth',
  'agent',
  'upgrade',
  'uninstall',
  'serve',
  'web',
  'models',
  'stats',
  'export',
  'import',
  'github',
  'pr',
  'session',
  'plugin',
  'plug',
  'db',
]);
const VALUE_FLAGS = new Set([
  '--log-level',
  '--port',
  '--hostname',
  '--mdns-domain',
  '--cors',
  '-m',
  '--model',
  '-s',
  '--session',
  '--prompt',
  '--agent',
  '--replay-limit',
]);

export function liveTuis(psText: string | null | undefined): Process[] {
  const out: Process[] = [];
  for (const line of (psText ?? '').split('\n')) {
    const m = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line.trim());
    if (!m) continue;
    const tty = m[4] ?? '',
      args = m[5] ?? '';
    const argv0 = args.split(/\s+/)[0] ?? '';
    if (!/(^|\/)opencode(\.exe)?$/.test(argv0)) continue;
    if (!tty || tty === '??' || tty === '?' || tty === '-') continue;
    const toks = args.slice(argv0.length).trim().split(/\s+/).filter(Boolean);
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

export interface OutsideRecord {
  pid: number;
  sessionId: string;
  cwd: string;
  kind: 'interactive';
  status: string;
  name: string;
  agent: 'opencode';
  exact: boolean;
  sure: boolean;
}

export function outsideRecords(
  inPanel: (pid: string) => boolean,
  {
    ps = null,
    claimed = new Set<string>(),
    takeClaimedExact = false,
    cwdOf = Procs.cwdOf,
    file = dbFile(),
  }: {
    ps?: string | null;
    claimed?: ReadonlySet<string>;
    takeClaimedExact?: boolean;
    cwdOf?: (pid: number) => string;
    file?: string;
  } = {},
): OutsideRecord[] {
  const text = ps ?? Procs.psText(Procs.procTableSync());
  const taken = new Set<string>(),
    out: OutsideRecord[] = [];
  const given = (args: string): string => /(?:--session|-s)[\s=]+(ses_[\dA-Za-z]{26})\b/.exec(args)?.[1] ?? '';
  const tuis = liveTuis(text).filter((x) => !inPanel(String(x.pid)));
  const named = tuis.filter((t) => given(t.args) !== '');
  const guessed = tuis.filter((t) => given(t.args) === '').map((t) => ({ t, cwd: cwdOf(t.pid) }));
  const guessesIn = (cwd: string): number => guessed.filter((g) => real(g.cwd) === real(cwd)).length;
  for (const t of named) {
    const sid = given(t.args);
    if (taken.has(sid) || (claimed.has(sid) && !takeClaimedExact) || !session(sid, file)) continue;
    taken.add(sid);
    const dir = session(sid, file)?.directory ?? '';
    out.push(record(t.pid, sid, dir === '' ? cwdOf(t.pid) : dir, true, true));
  }
  for (const { t, cwd } of guessed) {
    if (!cwd) continue;
    const sid = newest(cwd, t.start, file, new Set([...claimed, ...taken]));
    const row = sid ? session(sid, file) : null;
    if (!row) continue;
    const skippedNone = newest(cwd, t.start, file, taken) === sid;
    const madeHere = row.created >= t.start - 5000;
    taken.add(sid);
    out.push(record(t.pid, sid, cwd, false, guessesIn(cwd) === 1 && (skippedNone || madeHere)));
  }
  return out;
}

function record(pid: number, sid: string, cwd: string, exact: boolean, sure: boolean): OutsideRecord {
  return {
    pid,
    sessionId: sid,
    cwd,
    kind: 'interactive',
    status: '',
    name: path.basename(cwd || '') || 'OpenCode session',
    agent: 'opencode',
    exact,
    sure,
  };
}
