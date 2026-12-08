import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as Asks from '../asks.ts';
import { claudeQueue, readDialogue, readTail } from '../brief.ts';
import { TranscriptFile, isToolId, itemsBefore, toolInTranscript } from '../chat.ts';
import { claudeArgs, stateHooks } from '../claude_args.ts';
import { ask as askCommands } from '../commands.ts';
import { newestSid, sameConversation } from '../continued.ts';
import { outsideHolders, paneSessions, readRecords, stoppedAgents } from '../elsewhere.ts';
import * as Paste from '../paste.ts';
import { draftText, parseScreen, inputBoxText } from '../screen.ts';
import { isTrusted, trustFolder } from '../trust.ts';
import { ne } from '../truthy.ts';
import { accountHash, located } from './detect.ts';
import { claudeHookLimit } from './limits.ts';
import { probeClaude } from './probe.ts';
import { readingOf } from './quota.ts';
import { claudeStatusQuota, projectStatusLine, statusLine, userStatusLine } from './statusline.ts';
import type { AgentProvider, DetectIo, Detection, HistoryItem, SessionChat, SessionInfo } from './types.ts';

const SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const isUuid = (s: unknown): s is string => typeof s === 'string' && SID.test(s);

const projectsDir = (): string => path.join(os.homedir(), '.claude', 'projects');
const sessionsDir = (): string => path.join(os.homedir(), '.claude', 'sessions');

const slugOf = (folder: string): string => {
  let real = folder;
  try {
    real = fs.realpathSync(folder);
  } catch {}
  return real.replaceAll(/[^A-Za-z0-9]/g, '-');
};
const newestTranscript = (folder: string, sid: string): string =>
  newestSid(path.join(projectsDir(), slugOf(folder)), sid);
const transcriptPath = (folder: string, sid: string): string =>
  path.join(projectsDir(), slugOf(folder), sid + '.jsonl');

interface TranscriptLine {
  type?: string;
  cwd?: string;
  customTitle?: string;
  aiTitle?: string;
  lastPrompt?: string;
  timestamp?: string;
  message?: { model?: string; content?: string | ({ type?: string; text?: string } | null)[] };
}
function messageText(content: NonNullable<TranscriptLine['message']>['content']): unknown {
  if (Array.isArray(content))
    return content
      .map((x) => (x?.type === 'text' && typeof x.text === 'string' ? Paste.unwrapPastes(x.text) : ''))
      .join(' ');
  return typeof content === 'string' ? Paste.unwrapPastes(content) : content;
}
const tailCache = new Map<string, { mtime: number; v: SessionInfo }>();
function transcriptInfo(folder: string, sid: string): SessionInfo | null {
  if (!isUuid(sid)) return null;
  const file = transcriptPath(folder, sid);
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const c = tailCache.get(file);
  if (c && c.mtime === st.mtimeMs) return c.v;
  const size = st.size;
  const len = Math.min(size, 1024 * 1024);
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, size - len);
  fs.closeSync(fd);
  let reply = '';
  let prompt = '';
  let title = '';
  let lastMsg = 0;
  let model = '';
  const lines = buf.toString('utf8').split('\n');
  for (let i = lines.length - 1; i >= 0 && (!reply || !prompt || !title || !model); i--) {
    let j: TranscriptLine;
    try {
      j = JSON.parse(lines[i] ?? '') as TranscriptLine;
    } catch {
      continue;
    }
    if (!title && j.type === 'custom-title' && ne(j.customTitle)) title = j.customTitle;
    if (!title && j.type === 'ai-title' && ne(j.aiTitle)) title = j.aiTitle;
    if (!prompt && j.type === 'last-prompt' && ne(j.lastPrompt))
      prompt = Paste.unwrapPastes(j.lastPrompt).replaceAll(/\s+/g, ' ').slice(0, 200);
    if (!lastMsg && (j.type === 'user' || j.type === 'assistant') && ne(j.timestamp))
      lastMsg = Date.parse(j.timestamp) || 0;
    const m = j.message;
    if (!m) continue;
    if (!model && j.type === 'assistant' && ne(m.model) && m.model !== '<synthetic>') model = m.model;
    const raw = messageText(m.content);
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const text = raw.replaceAll(/\s+/g, ' ').trim();
    if (!reply && j.type === 'assistant') reply = text.slice(0, 300);
    if (!prompt && j.type === 'user' && !/^<|^\[Request interrupted/.test(text)) prompt = text.slice(0, 200);
  }
  const v = {
    reply,
    prompt,
    title,
    mtime: st.mtimeMs,
    lastMsg,
    final: Asks.finalText(lines),
    ...(model ? { model } : {}),
  };
  tailCache.set(file, { mtime: st.mtimeMs, v });
  return v;
}

function readHead(file: string, bytes = 64 * 1024): string {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(bytes);
  const n = fs.readSync(fd, buf, 0, bytes, 0);
  fs.closeSync(fd);
  return buf.subarray(0, n).toString('utf8');
}
function summarize(file: string): { title: string; first: string; cwd: string } {
  let title = '';
  let first = '';
  let cwd = '';
  try {
    const head = readHead(file);
    for (const line of head.split('\n')) {
      if (!line.trim()) continue;
      let j: TranscriptLine;
      try {
        j = JSON.parse(line) as TranscriptLine;
      } catch {
        continue;
      }
      if (!cwd && ne(j.cwd)) cwd = j.cwd;
      if (j.type === 'custom-title' && ne(j.customTitle)) title = j.customTitle;
      if (!first && j.type === 'user' && j.message) {
        const c = messageText(j.message.content);
        if (typeof c === 'string' && !/^<(local-command|command-|system)/.test(c.trim()))
          first = c.replaceAll(/\s+/g, ' ').trim().slice(0, 140);
      }
      if (first && cwd) break;
    }
  } catch {}
  return { title, first, cwd };
}
function history(folder: string): HistoryItem[] {
  const dir = path.join(projectsDir(), slugOf(folder));
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => {
      const p = path.join(dir, f);
      return { sid: f.slice(0, -6), mtime: fs.statSync(p).mtimeMs, file: p };
    })
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 25)
    .map(({ sid, mtime, file }) => {
      const { title, first } = summarize(file);
      return { sid, mtime, title, first };
    })
    .filter((x) => x.first || x.title);
}

function recentFolders(): { folder: string; mtime: number }[] {
  let dirs: string[];
  try {
    dirs = fs.readdirSync(projectsDir());
  } catch {
    return [];
  }
  const out: { folder: string; mtime: number }[] = [];
  for (const d of dirs) {
    const dir = path.join(projectsDir(), d);
    let files: string[];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
    } catch {
      continue;
    }
    const newest = files.map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.m - a.m)[0];
    if (!newest) continue;
    const { cwd } = summarize(path.join(dir, newest.f));
    if (cwd) out.push({ folder: cwd, mtime: newest.m });
  }
  return out;
}

type ChatFile = InstanceType<typeof TranscriptFile> & { out?: SessionChat };
const chatCache = new Map<string, ChatFile>();
function chat(sid: string, folder: string): SessionChat {
  if (!isUuid(sid)) return { sid: '', mtime: 0, items: [] };
  const file = transcriptPath(folder, sid);
  let t = chatCache.get(file);
  if (!t) {
    t = new TranscriptFile(file, { limit: 300 });
    chatCache.set(file, t);
  }
  let r: ReturnType<ChatFile['read']>;
  try {
    r = t.read();
  } catch {
    chatCache.delete(file);
    return { sid, mtime: 0, items: [] };
  }
  if (t.out?.items !== r.items) t.out = { sid, mtime: r.mtime, items: r.items, more: r.more };
  return t.out;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
async function detect(io: DetectIo): Promise<Detection> {
  const at = await located(io, 'claude', 'Claude Code', 'Install it from https://claude.com/claude-code');
  if (!('file' in at)) return at;
  const { file, version } = at;
  let j: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse((await io.run(file, ['auth', 'status'], 8000)) ?? '');
    if (typeof v === 'object' && v !== null) j = v as Record<string, unknown>;
  } catch {}
  const loggedIn = typeof j['loggedIn'] === 'boolean' ? j['loggedIn'] : null;
  const subscription = str(j['subscriptionType']);
  const method = str(j['authMethod']);
  const plan = subscription || (loggedIn === true && method !== '' && method !== 'claude.ai' ? method : '');
  const org = str(j['orgId']);
  return {
    installed: true,
    version,
    loggedIn,
    plan,
    account: org ? accountHash(`claude:${org}`) : '',
    reason: loggedIn === false ? 'Claude Code is not signed in. Run claude and sign in with /login.' : '',
  };
}

export const claude: AgentProvider = {
  id: 'claude',
  name: 'Claude Code',
  short: 'Claude',
  bin: 'claude',
  sessionEnv: 'CLAUDE_CODE_SESSION_ID',
  can: {
    resume: true,
    images: true,
    commands: true,
    asks: true,
    migrate: true,
    fork: true,
  },
  input: {
    clearKey: 'C-u',
    clearAlways: true,
    clearUntilEmpty: false,
    pasteOver: Paste.PASTE_OVER,
    pastedCount: 'newlines',
    exitCommand: '/exit',
    settleMs: 0,
    menuGuardMs: 0,
  },
  availability: () => ({ available: true }),
  availabilityAsync: () => Promise.resolve({ available: true }),
  probeQuota: async (io) => readingOf(await probeClaude({ home: io.home, env: io.env, now: Date.now() })),
  limitFromHook: claudeHookLimit,
  trustFolder: (o) => trustFolder(o),
  statusLineQuota: claudeStatusQuota,
  detect,
  start: (c) => {
    const hooks = c.hookPort === null ? null : stateHooks(c.hookPort);
    const project = projectStatusLine(c.folder, (f) => isTrusted(f));
    const line =
      c.hookPort === null ? null : statusLine(c.hookPort, project ?? userStatusLine(os.homedir(), process.env));
    const variant =
      line && project ? createHash('sha256').update(JSON.stringify(project)).digest('hex').slice(0, 12) : '';
    const extra = claudeArgs(c.brain, c.inst, hooks, line, variant);
    return {
      command: (c.sid ? `claude --resume ${c.sid}${c.fork === true ? ' --fork-session' : ''}` : 'claude') + extra,
      gate: hooks !== null,
      markStarted: false,
    };
  },
  parseScreen,
  inputBoxText,
  draftText,
  listCommands: (folder) => askCommands(folder),
  resolveSid: (i) => {
    const exact = i.running ? i.paneSid : '';
    const newest = newestSid(path.join(projectsDir(), slugOf(i.folder)), exact || i.sid);
    return newest && newest !== i.sid ? newest : '';
  },
  sameConversation: (folder, recSid, sid) => sameConversation(path.join(projectsDir(), slugOf(folder)), recSid, sid),
  info: (sid, folder) => transcriptInfo(folder, sid),
  chat,
  dialogue: (sid, folder) => (isUuid(sid) ? readDialogue(transcriptPath(folder, sid)) : []),
  sessionFile: (sid, folder) => {
    if (!isUuid(sid)) return null;
    const file = transcriptPath(folder, sid);
    return fs.existsSync(file) ? file : null;
  },
  transcript: {
    itemId: isUuid,
    toolId: isToolId,
    before: (file, beforeId, count) => itemsBefore(file, beforeId, { count }),
    tool: (file, id) => toolInTranscript(file, id),
  },
  recordsDir: '~/.claude/projects',
  history,
  newestSid: newestTranscript,
  ownQueue: (sid, folder) => (isUuid(sid) ? claudeQueue(readTail(transcriptPath(folder, sid), 512 * 1024)) : 0),
  recentFolders,
  outside: (o) => {
    const records = readRecords(sessionsDir());
    return {
      records: [...outsideHolders(records, o.inPanel).values()],
      paneSids: paneSessions(records, o.parent, o.panes),
      stoppedAgents: stoppedAgents(records, o.parent, o.panes, o.stopped ?? (() => false)),
    };
  },
};
