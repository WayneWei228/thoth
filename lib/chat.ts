import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { PATH_RE as ATTACH_RE } from './attachments.ts';
import * as Paste from './paste.ts';
import { baseName } from './paths.ts';
import { ne, truthy } from './truthy.ts';

const HIDDEN_USER =
  /^\s*(<command-|<local-command|<system-reminder|<bash-|<agent-message|<task-notification|<user-prompt-submit-hook|Caveat: The messages below)/;
const IMAGE_RE = /\.(?:png|jpe?g|gif|webp|heic)$/i;

export interface ImageRef {
  src?: string;
  path?: string;
}
export interface FileRef {
  path: string;
  name: string;
  ext: string;
}
export interface UserItem {
  id: string;
  role: 'user';
  ts: string | undefined;
  text: string;
  images: ImageRef[];
  files: FileRef[];
  queued?: boolean;
  summary?: true;
  endsTurn?: boolean;
  turnSeconds?: number;
}
export interface TextBlock {
  type: 'text';
  text: string;
}
export interface ThinkingBlock {
  type: 'thinking';
  text: string;
  seconds: number | null;
  key: string;
}
export interface SentFiles {
  caption: string;
  images: { path: string }[];
  files: FileRef[];
}
export interface ToolBlock {
  type: 'tool';
  id: string | undefined;
  name: string | undefined;
  summary: string;
  detail?: string;
  status: string;
  result: string;
  resultLines?: number;
  images: ImageRef[];
  sent?: SentFiles;
  owner?: AssistantItem;
  fullResult?: string;
  toolUseResult?: { structuredPatch: unknown[] };
  input?: Record<string, unknown>;
  cwd?: string;
  codexPatch?: string;
}
export type Block = TextBlock | ThinkingBlock | ToolBlock;
export interface AssistantItem {
  id: string;
  role: 'assistant';
  ts: string | undefined;
  endTs: string | undefined;
  blocks: Block[];
  msgId?: string;
  cwd?: string;
  endsTurn?: boolean;
  turnSeconds?: number;
}
export type ChatItem = UserItem | AssistantItem;

interface RawBlock {
  type?: string;
  text?: string;
  thinking?: unknown;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
  source?: { type?: string; data?: string; media_type?: string; url?: string } | null;
}

interface RawLine {
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  type?: string;
  uuid: string;
  timestamp?: string;
  cwd?: string;
  attachment?: { type?: string; prompt?: unknown } | null;
  message?: { id?: string; content?: unknown } | null;
  toolUseResult?: unknown;
}

function hide(o: object, k: string, v: unknown): void {
  Object.defineProperty(o, k, { value: v, enumerable: false, writable: true });
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as (RawBlock | null)[])
    .filter((b) => b?.type === 'text')
    .map((b) => b?.text)
    .join('\n');
}

function imageSrc(block: RawBlock | null | undefined): ImageRef | null {
  const s = block?.source;
  if (s?.type === 'base64' && ne(s.data))
    return { src: `data:${(s.media_type ?? '') || 'image/png'};base64,${s.data}` };
  if (s?.type === 'url' && ne(s.url)) return { src: s.url };
  return null;
}

const isImage = (x: ImageRef | null): x is ImageRef => x !== null;

function sentFiles(block: RawBlock, cwd: string | undefined): SentFiles | null {
  const input = block.input ?? {};
  const list = input['files'];
  if (block.name !== 'SendUserFile' || !Array.isArray(list)) return null;
  const paths = (list as unknown[])
    .filter((f): f is string => typeof f === 'string' && f.trim() !== '')
    .map((f) => path.resolve((cwd ?? '') || '/', f));
  const images = paths.filter((p) => IMAGE_RE.test(p)).map((p) => ({ path: p }));
  const files = paths
    .filter((p) => !IMAGE_RE.test(p))
    .map((p) => ({ path: p, name: path.basename(p), ext: path.extname(p).slice(1).toLowerCase() }));
  if (images.length === 0 && files.length === 0) return null;
  const caption = input['caption'];
  return { caption: typeof caption === 'string' ? caption.trim() : '', images, files };
}

export function summarizeTool(name: string | undefined, input: Record<string, unknown> = {}): string {
  const pick = (...keys: string[]): string | undefined =>
    keys.map((k) => input[k]).find((v): v is string => typeof v === 'string' && v.trim() !== '');
  let s: string | undefined;
  switch (name) {
    case 'Bash': {
      s = pick('command');
      break;
    }
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'NotebookEdit': {
      s = pick('file_path', 'notebook_path');
      break;
    }
    case 'Glob':
    case 'Grep': {
      s = pick('pattern');
      break;
    }
    case 'WebFetch': {
      s = pick('url');
      break;
    }
    case 'WebSearch': {
      s = pick('query');
      break;
    }
    case 'Task':
    case 'Agent': {
      s = pick('description', 'prompt');
      break;
    }
    case 'TodoWrite': {
      const todos = input['todos'];
      s = Array.isArray(todos) ? `${String(todos.length)} todos` : '';
      break;
    }
    case undefined:
    default: {
      s = pick('description', 'command', 'file_path', 'url', 'query', 'path', 'name');
    }
  }
  if (!ne(s)) {
    try {
      s = JSON.stringify(input);
    } catch {
      s = '';
    }
  }
  return s.replaceAll(/\s+/g, ' ').slice(0, 160);
}

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

export function toolDetail(name: string | undefined, input: Record<string, unknown> = {}, summary = ''): string | null {
  if (name !== undefined && FILE_TOOLS.has(name)) {
    const p = [input['file_path'], input['notebook_path']].find((v): v is string => typeof v === 'string' && v !== '');
    return p !== undefined && p !== summary && p.length <= 4000 ? p : null;
  }
  const command = input['command'];
  if (name !== 'Bash' || typeof command !== 'string') return null;
  const full = command.trim().slice(0, 4000);
  return full && full !== summary ? full : null;
}

export function filesOf(text: string, images: ImageRef[]): FileRef[] {
  const files: FileRef[] = [];
  for (const p of text.match(ATTACH_RE) ?? []) {
    if (IMAGE_RE.test(p)) images.push({ path: p });
    else files.push({ path: p, name: baseName(p), ext: (p.split('.').pop() ?? '').toLowerCase() });
  }
  return files;
}

function visible(it: ChatItem): boolean {
  return it.role === 'user' || it.blocks.some((b) => b.type !== 'thinking' || b.text !== '');
}

export class TranscriptParser {
  keep: number;
  raw: ChatItem[];
  tools: Map<string | undefined, ToolBlock>;
  current: AssistantItem | null;
  lastTs: string | null;
  turnStart: string | null | undefined;
  dropped = 0;

  constructor({ keep = 300 }: { keep?: number } = {}) {
    this.keep = keep;
    this.raw = [];
    this.tools = new Map();
    this.current = null;
    this.lastTs = null;
    this.turnStart = null;
  }

  feed(text: string): this {
    for (const line of text.split('\n')) this.line(line);
    if (this.raw.length > this.keep + Math.max(50, this.keep >> 1)) this.trim();
    return this;
  }

  line(line: string): void {
    if (!line.trim()) return;
    let j: RawLine;
    try {
      j = JSON.parse(line) as RawLine;
    } catch {
      return;
    }
    if (j.isMeta === true || j.isSidechain === true) return;
    const items = this.raw;
    const att = j.type === 'attachment' && j.attachment?.type === 'queued_command' ? j.attachment : null;
    if (att) {
      const text = Paste.unwrapPastes(textOf(att.prompt)).trim();
      if (text && !HIDDEN_USER.test(text)) {
        const images: ImageRef[] = [];
        const files = filesOf(text, images);
        items.push({ id: j.uuid, role: 'user', ts: j.timestamp, text, images, files, queued: true });
        this.current = null;
      }
      if (ne(j.timestamp)) this.lastTs = j.timestamp;
      return;
    }
    const m = j.message;
    if (!m) return;
    const prevTs = this.lastTs;
    if (ne(j.timestamp)) this.lastTs = j.timestamp;

    if (j.type === 'user') {
      this.userLine(j, m.content);
      return;
    }

    if (j.type === 'assistant' && Array.isArray(m.content)) {
      this.assistantLine(j, m.id, m.content as RawBlock[], prevTs);
    }
  }

  private userLine(j: RawLine, content: unknown): void {
    const blocks = Array.isArray(content) ? (content as (RawBlock | null)[]) : null;
    if (blocks?.some((b) => b?.type === 'tool_result') === true) {
      for (const b of blocks) {
        if (b?.type !== 'tool_result') continue;
        const t = this.tools.get(b.tool_use_id);
        if (!t) continue;
        t.status = b.is_error === true ? 'error' : 'done';
        if (t.owner && ne(j.timestamp)) t.owner.endTs = j.timestamp;
        const parts: RawBlock[] = Array.isArray(b.content)
          ? (b.content as RawBlock[])
          : [{ type: 'text', text: truthy(b.content) ? String(b.content) : '' }];
        const full = parts
          .filter((p) => p.type === 'text')
          .map((p) => p.text)
          .join('\n');
        t.result = full.slice(0, 2000);
        if (full.length > 2000) t.resultLines = full.split('\n').length;
        hide(t, 'fullResult', full.slice(0, 256 * 1024));
        const r = j.toolUseResult as { structuredPatch?: unknown } | null | undefined;
        if (r && typeof r === 'object' && Array.isArray(r.structuredPatch))
          hide(t, 'toolUseResult', { structuredPatch: r.structuredPatch });
        t.images = parts
          .filter((p) => p.type === 'image')
          .map((p) => imageSrc(p))
          .filter((x) => isImage(x));
      }
      return;
    }
    const text = Paste.unwrapPastes(textOf(content)).trim();
    if (!text && blocks?.some((b) => b?.type === 'image') !== true) return;
    if (HIDDEN_USER.test(text)) return;
    const images: ImageRef[] = blocks
      ? blocks
          .filter((b) => b?.type === 'image')
          .map((b) => imageSrc(b))
          .filter((x) => isImage(x))
      : [];
    const files = filesOf(text, images);
    const item: UserItem = { id: j.uuid, role: 'user', ts: j.timestamp, text, images, files };
    if (j.isCompactSummary === true) item.summary = true;
    this.raw.push(item);
    this.current = null;
  }

  private assistantLine(j: RawLine, msgId: string | undefined, content: RawBlock[], prevTs: string | null): void {
    let current = this.current;
    if (!current || current.msgId !== msgId) {
      current = this.current = {
        id: j.uuid,
        role: 'assistant',
        ts: j.timestamp,
        endTs: j.timestamp,
        blocks: [],
      };
      hide(current, 'msgId', msgId);
      hide(current, 'cwd', j.cwd ?? '');
      this.raw.push(current);
    }
    if (ne(j.timestamp)) current.endTs = j.timestamp;
    for (const b of content) {
      if (b.type === 'text' && ne(b.text) && b.text.trim() !== '') current.blocks.push({ type: 'text', text: b.text });
      else if (b.type === 'thinking' || b.type === 'redacted_thinking') {
        const text = b.type === 'thinking' && truthy(b.thinking) ? String(b.thinking).trim() : '';
        const ms = ne(prevTs) && ne(j.timestamp) ? Date.parse(j.timestamp) - Date.parse(prevTs) : null;
        current.blocks.push({
          type: 'thinking',
          text,
          seconds: ms !== null && ms > 0 ? Math.max(1, Math.round(ms / 1000)) : null,
          key: `${j.uuid}:${String(current.blocks.length)}`,
        });
      } else if (b.type === 'tool_use') {
        const t: ToolBlock = {
          type: 'tool',
          id: b.id,
          name: b.name,
          summary: summarizeTool(b.name, b.input),
          status: 'running',
          result: '',
          images: [],
        };
        const detail = toolDetail(b.name, b.input, t.summary);
        if (ne(detail)) t.detail = detail;
        const sent = sentFiles(b, j.cwd);
        if (sent) t.sent = sent;
        this.tools.set(b.id, t);
        Object.defineProperty(t, 'owner', { value: current, enumerable: false });
        hide(t, 'input', b.input ?? {});
        hide(t, 'cwd', j.cwd ?? '');
        current.blocks.push(t);
      }
    }
  }

  trim(): void {
    let shown = 0,
      cut = this.raw.length;
    while (cut > 0 && shown < this.keep) {
      cut--;
      const it = this.raw[cut];
      if (it && visible(it)) shown++;
    }
    if (cut <= 0) return;
    const gone = new Set<ChatItem>(this.raw.slice(0, cut));
    for (const it of gone) if (it.role === 'user') this.turnStart = it.ts;
    for (const [id, t] of this.tools) if (t.owner && gone.has(t.owner)) this.tools.delete(id);
    this.raw = this.raw.slice(cut);
    this.dropped += cut;
  }

  items(limit: number = this.keep): ChatItem[] {
    const out: ChatItem[] = [];
    for (const it of this.raw) {
      if (it.role === 'user') {
        out.push(it);
        continue;
      }
      const blocks = it.blocks.filter((b) => b.type !== 'thinking' || b.text !== '');
      if (blocks.length === 0) continue;
      const copy: AssistantItem = { ...it, blocks };
      hide(copy, 'cwd', it.cwd);
      out.push(copy);
    }
    let turnStart = this.turnStart;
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
}

export function parseTranscript(jsonl: string, { limit = 200 }: { limit?: number } = {}): ChatItem[] {
  return new TranscriptParser({ keep: limit }).feed(jsonl).items(limit);
}

export type FsLike = Pick<typeof fs, 'statSync' | 'openSync' | 'readSync' | 'closeSync'>;

export interface TranscriptView {
  mtime: number;
  items: ChatItem[];
  more: boolean;
}

export class TranscriptFile {
  file: string;
  limit: number;
  chunk: number;
  parser!: TranscriptParser;
  offset!: number;
  ino!: number | null;
  mtime!: number;
  size!: number;
  v!: TranscriptView | null;

  constructor(file: string, { limit = 300, chunk = 8 << 20 }: { limit?: number; chunk?: number } = {}) {
    this.file = file;
    this.limit = limit;
    this.chunk = chunk;
    this.reset();
  }

  reset(): void {
    this.parser = new TranscriptParser({ keep: this.limit });
    this.offset = 0;
    this.ino = null;
    this.mtime = 0;
    this.size = -1;
    this.v = null;
  }

  read(fsMod: FsLike = fs): TranscriptView {
    const st = fsMod.statSync(this.file);
    if (this.v && st.size === this.size && st.mtimeMs === this.mtime && st.ino === this.ino) return this.v;
    if (st.size < this.offset || (this.ino !== null && st.ino !== this.ino)) this.reset();
    this.ino = st.ino;
    const fd = fsMod.openSync(this.file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(this.chunk, Math.max(1, st.size - this.offset)));
      let rest = Buffer.alloc(0);
      while (this.offset + rest.length < st.size) {
        const n = fsMod.readSync(fd, buf, 0, buf.length, this.offset + rest.length);
        if (n <= 0) break;
        const data = rest.length > 0 ? Buffer.concat([rest, buf.subarray(0, n)]) : buf.subarray(0, n);
        const nl = data.lastIndexOf(10);
        if (nl < 0) {
          rest = Buffer.from(data);
          continue;
        }
        this.parser.feed(data.toString('utf8', 0, nl + 1));
        this.offset += nl + 1;
        rest = Buffer.from(data.subarray(nl + 1));
      }
    } finally {
      fsMod.closeSync(fd);
    }
    this.size = st.size;
    this.mtime = st.mtimeMs;
    const all = this.parser.items(Number.MAX_SAFE_INTEGER);
    const items = all.slice(-this.limit);
    this.v = { mtime: st.mtimeMs, items, more: this.parser.dropped > 0 || all.length > items.length };
    return this.v;
  }
}

async function scanTranscript(
  file: string,
  parser: TranscriptParser,
  stop: (line: string) => boolean,
  chunk: number,
): Promise<boolean> {
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(chunk);
    const utf8 = new StringDecoder('utf8');
    let rest = '';
    let pos = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead <= 0) return false;
      pos += bytesRead;
      const lines = (rest + utf8.write(buf.subarray(0, bytesRead))).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        parser.feed(line);
        if (stop(line)) return true;
      }
    }
  } finally {
    await fh.close();
  }
}

export async function itemsBefore(
  file: string,
  beforeId: string,
  { count = 200, chunk = 1 << 20 }: { count?: number; chunk?: number } = {},
): Promise<{ items: ChatItem[]; more: boolean }> {
  const parser = new TranscriptParser({ keep: count + 1 });
  const found = await scanTranscript(
    file,
    parser,
    (line) => line.includes(beforeId) && parser.raw.some((it) => it.id === beforeId),
    chunk,
  );
  if (!found) return { items: [], more: false };
  const all = parser.items(Number.MAX_SAFE_INTEGER);
  const k = all.findIndex((it) => it.id === beforeId);
  const before = k < 0 ? all : all.slice(0, k);
  return { items: before.slice(-count), more: parser.dropped > 0 || before.length > count };
}

export async function toolInTranscript(
  file: string,
  toolId: string,
  { chunk = 1 << 20 }: { chunk?: number } = {},
): Promise<ToolBlock | null> {
  const parser = new TranscriptParser({ keep: 50 });
  let tool: ToolBlock | null = null;
  await scanTranscript(
    file,
    parser,
    (line) => {
      if (!line.includes(toolId)) return false;
      tool = parser.tools.get(toolId) ?? tool;
      return tool !== null && tool.status !== 'running';
    },
    chunk,
  );
  return tool;
}

export function isToolId(id: string): boolean {
  return /^[\w-]{1,64}$/.test(id);
}

export function crossSite(headers: Record<string, string | string[] | undefined>): boolean {
  return headers['sec-fetch-site'] === 'cross-site';
}

export class TranscriptReads {
  private readonly running = new Map<string, Promise<unknown>>();
  private readonly max: number;
  constructor(max = 2) {
    this.max = max;
  }

  run<T>(key: string, read: () => Promise<T>): Promise<T> | null {
    const same = this.running.get(key) as Promise<T> | undefined;
    if (same) return same;
    if (this.running.size >= this.max) return null;
    const p = read().finally(() => this.running.delete(key));
    this.running.set(key, p);
    return p;
  }
}

interface PagesOptions<T> {
  perSession: number;
  sessions: number;
  maxBytes: number;
  size: (v: T) => number;
  trim: (v: T, maxBytes: number) => T;
}
export class RecentPages<T> {
  private readonly bySid = new Map<string, Map<string, T>>();
  private readonly o: PagesOptions<T>;
  constructor(o: PagesOptions<T>) {
    this.o = o;
  }

  add(sid: string, key: string, page: T): void {
    const pages = this.bySid.get(sid) ?? new Map<string, T>();
    this.bySid.delete(sid);
    pages.delete(key);
    pages.set(key, this.o.size(page) > this.o.maxBytes ? this.o.trim(page, this.o.maxBytes) : page);
    let bytes = 0;
    for (const v of pages.values()) bytes += this.o.size(v);
    for (const [k, v] of pages) {
      if (pages.size <= this.o.perSession && bytes <= this.o.maxBytes) break;
      if (k === key) continue;
      pages.delete(k);
      bytes -= this.o.size(v);
    }
    this.bySid.set(sid, pages);
    while (this.bySid.size > this.o.sessions) this.bySid.delete(this.bySid.keys().next().value ?? '');
  }

  of(sid: string): T[] {
    return [...(this.bySid.get(sid)?.values() ?? [])];
  }

  find<R>(sid: string, pick: (v: T) => R | undefined): R | undefined {
    const pages = this.bySid.get(sid);
    if (!pages) return undefined;
    for (const [k, v] of [...pages].reverse()) {
      const r = pick(v);
      if (r === undefined) continue;
      pages.delete(k);
      pages.set(k, v);
      this.bySid.delete(sid);
      this.bySid.set(sid, pages);
      return r;
    }
    return undefined;
  }
}

function newEpoch(): string {
  return crypto.randomBytes(6).toString('hex');
}

function onlyGrew(old: string[], ids: string[]): boolean {
  if (old.length === 0 || ids.length === 0) return true;
  let k = old.indexOf(ids[0] ?? '');
  if (k < 0) return !ids.some((id) => old.includes(id));
  for (let i = 0; k < old.length; i++, k++) if (ids[i] !== old[k]) return false;
  return true;
}

export class ChatRevisions<T extends { id: string } = ChatItem> {
  epoch: string;
  seq: number;
  items: T[] | null;
  revs: Map<string, { sig: string; rev: number }>;
  ids: string[];

  constructor() {
    this.epoch = newEpoch();
    this.seq = 0;
    this.items = null;
    this.revs = new Map();
    this.ids = [];
  }

  update(items: T[]): this {
    if (items === this.items) return this;
    const ids = items.map((it) => it.id);
    if (!onlyGrew(this.ids, ids)) {
      this.epoch = newEpoch();
      this.seq = 0;
      this.revs = new Map();
    }
    this.seq++;
    const revs = new Map<string, { sig: string; rev: number }>();
    for (const it of items) {
      const sig = crypto.createHash('sha1').update(JSON.stringify(it)).digest('base64');
      const old = this.revs.get(it.id);
      revs.set(it.id, old?.sig === sig ? old : { sig, rev: this.seq });
    }
    this.items = items;
    this.revs = revs;
    this.ids = ids;
    return this;
  }

  get token(): string {
    return `${this.epoch}.${String(this.seq)}`;
  }

  since(token: string | null | undefined): T[] | null {
    const [epoch, n] = (token ?? '').split('.');
    const seq = Number(n);
    if (!this.items || epoch !== this.epoch || !Number.isInteger(seq) || seq < 0 || seq > this.seq) return null;
    return this.items.filter((it) => (this.revs.get(it.id)?.rev ?? 0) > seq);
  }
}

export function wasSentFile(items: ChatItem[], file: string): boolean {
  return items.some(
    (it) =>
      it.role === 'assistant' &&
      it.blocks.some(
        (b) =>
          b.type === 'tool' &&
          b.sent !== undefined &&
          b.status === 'done' &&
          [...b.sent.images, ...b.sent.files].some((f) => f.path === file),
      ),
  );
}

export function wasSent(items: ChatItem[], file: string): boolean {
  return items.some(
    (it) =>
      it.role === 'assistant' &&
      it.blocks.some(
        (b) =>
          b.type === 'tool' &&
          b.sent !== undefined &&
          b.status === 'done' &&
          b.sent.images.some((im) => im.path === file),
      ),
  );
}

export interface Echo {
  text: string;
  at: number;
  phase?: string;
  [key: string]: unknown;
}

export const NOT_DELIVERED_MS = 30_000;
const FAILED_MAX_AGE = 24 * 3_600_000;

export function pendingEchoes<E extends Echo>(
  echoes: E[] | null | undefined,
  items: ChatItem[] | null | undefined,
  now: number = Date.now(),
  maxAge = 120_000,
  mayFail = true,
): E[] {
  const norm = (t: string | null | undefined): string => (t ?? '').replaceAll(/\s+/g, ' ').trim();
  const users = (items ?? []).filter((it): it is UserItem => it.role === 'user');
  const used = new Set<UserItem>();
  const out: E[] = [];
  for (const e of echoes ?? []) {
    const want = norm(e.text).slice(0, 80);
    const hit = users.find(
      (u) => !used.has(u) && !(Date.parse(u.ts ?? '') < e.at - 2000) && norm(u.text).includes(want),
    );
    if (hit) {
      used.add(hit);
      continue;
    }
    const failed = e.phase === 'failed' || (mayFail && e.phase === 'sending' && now - e.at > NOT_DELIVERED_MS);
    if (now - e.at > (failed ? FAILED_MAX_AGE : maxAge)) continue;
    out.push(failed && e.phase !== 'failed' ? { ...e, phase: 'failed' } : e);
  }
  return out;
}

export function missingChatStatus(snap: { ts: number; down?: boolean }, restoring: boolean): 404 | 503 {
  return snap.ts === 0 || snap.down === true || restoring ? 503 : 404;
}
