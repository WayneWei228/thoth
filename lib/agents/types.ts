import type { ChatItem, ToolBlock } from '../chat.ts';
import type { BrainFiles } from '../claude_args.ts';
import type { ProcessRecord } from '../elsewhere.ts';
import type { LimitHit } from './limits.ts';
import type { ProbeReading } from './quota.ts';
import type { MenuOption } from '../screen.ts';

export interface Availability {
  available: boolean;
  version?: string;
  reason?: string;
}

export interface StartContext {
  sid: string;
  folder: string;
  brain: BrainFiles | null;
  hookPort: number | null;
  hookHost: string;
  inst: { test?: string; home: string };
  fork?: boolean;
}

export interface StartPlan {
  command: string;
  gate: boolean;
  markStarted: boolean;
}

export interface ScreenRead {
  state: string;
  last: string;
  options: MenuOption[];
  question: string;
  live?: string;
  selected?: number;
  background?: boolean;
}

export interface SessionInfo {
  reply: string;
  prompt: string;
  title: string;
  mtime: number;
  lastMsg: number;
  busy?: boolean;
  final?: string;
  model?: string;
}

export interface SessionChat {
  sid: string;
  mtime: number;
  items: ChatItem[];
  more?: boolean;
}

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

export interface HistoryItem {
  sid: string;
  mtime: number;
  title: string;
  first: string;
}

export interface OutsideScan {
  inPanel: (pid: string) => boolean;
  parent: Map<string, string>;
  panes: Set<string>;
  claimed: ReadonlySet<string>;
  takeClaimedExact?: boolean;
  ps?: string;
  stopped?: (pid: string) => boolean;
}

export interface SidInput {
  running: boolean;
  sid: string;
  folder: string;
  started: number;
  hookSid: string;
  paneSid: string;
  claimed: ReadonlySet<string>;
}

export interface Capabilities {
  resume: boolean;
  images: boolean;
  commands: boolean;
  asks: boolean;
  migrate: boolean;
  fork: boolean;
}

export interface TranscriptReader {
  itemId: (id: string) => boolean;
  toolId: (id: string) => boolean;
  before: (file: string, beforeId: string, count: number) => Promise<{ items: ChatItem[]; more: boolean }>;
  tool: (file: string, toolId: string) => Promise<ToolBlock | null>;
}

export interface InputRules {
  clearKey: string;
  clearAlways: boolean;
  clearUntilEmpty: boolean;
  pasteOver: number;
  pastedCount: 'newlines' | 'lines';
  exitCommand: string;
  settleMs: number;
  menuGuardMs: number;
}

export interface Detection {
  installed: boolean;
  version: string;
  loggedIn: boolean | null;
  plan: string;
  account: string;
  reason: string;
}

export interface DetectIo {
  which: (bin: string) => string | null;
  run: (bin: string, args: string[], timeoutMs: number) => Promise<string | null>;
  read: (file: string) => string | null;
  exists: (file: string) => boolean;
  env: NodeJS.ProcessEnv;
  home: string;
}

export interface QuotaIo {
  home: string;
  env: NodeJS.ProcessEnv;
  which: (bin: string) => string | null;
}

export interface AgentProvider {
  readonly id: string;
  readonly name: string;
  readonly short: string;
  readonly bin: string;
  readonly sessionEnv: string;
  readonly can: Capabilities;
  readonly input: InputRules;
  readonly menuKeys?: { prev: string; next: string; styled: boolean };
  isSid?: (sid: string) => boolean;
  availability: () => Availability;
  probeQuota?: (io: QuotaIo) => Promise<ProbeReading>;
  probeAfterFailure?: boolean;
  limitFromHook?: (event: string, payload: unknown, nowMs: number) => LimitHit | null;
  statusLineQuota?: (input: unknown, nowMs: number) => ProbeReading | null;
  availabilityAsync: () => Promise<Availability>;
  detect: (io: DetectIo) => Promise<Detection>;
  start: (ctx: StartContext) => StartPlan;
  parseScreen: (screen: string) => ScreenRead;
  inputBoxText: (screen: string) => string;
  forkInput?: string;
  forks?: (screen: string) => number;
  forkPoint?: (sid: string) => number;
  draftText?: (styledScreen: string) => string;
  listCommands?: (folder: string) => Promise<unknown[]>;
  pasteDialog?: (screen: string) => boolean;
  trustFolder?: (o: { folder: string; workRoot: string }) => 'trusted' | 'already';
  trustOwnFolder?: (folder: string) => 'trusted' | 'already';
  received?: (win: { sid: string; folder: string; started: number }, text: string, since: number) => boolean;
  noteSessionFile?: (sid: string, file: string) => void;
  resolveSid: (i: SidInput) => string;
  sameConversation: (folder: string, recSid: string, sid: string) => boolean;
  info: (sid: string, folder: string) => SessionInfo | null;
  chat: (sid: string, folder: string, limit?: number) => SessionChat;
  sessionFile: (sid: string, folder: string) => string | null;
  conversationStarted?: (sid: string) => boolean;
  transcript?: TranscriptReader;
  readonly recordsDir: string;
  dialogue: (sid: string, folder: string) => Turn[];
  history: (folder: string) => HistoryItem[];
  newestSid?: (folder: string, sid: string) => string;
  ownQueue?: (sid: string, folder: string) => number;
  recentFolders?: () => { folder: string; mtime: number }[];
  outside?: (o: OutsideScan) => {
    records: ProcessRecord[];
    paneSids?: Map<string, string>;
    stoppedAgents?: Map<string, { pid: string; sid: string }>;
  };
}
