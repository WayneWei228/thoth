import * as OpenCode from '../opencode.ts';
import { located } from './detect.ts';
import { hookSidFree, turnsOf } from './turns.ts';
import type { AgentProvider, DetectIo, Detection } from './types.ts';

export function signedIn(listing: string | null): boolean | null {
  if (listing === null) return null;
  const stored = /\b([1-9]\d*)\s+credentials?\b/i.test(listing);
  const env = /\b[1-9]\d*\s+environment variables?\b/i.test(listing);
  return stored || env ? true : null;
}

async function detect(io: DetectIo): Promise<Detection> {
  const at = await located(io, 'opencode', OpenCode.NAME, `Install it with: ${OpenCode.INSTALL}`);
  if (!('file' in at)) return at;
  const loggedIn = signedIn(await io.run(at.file, ['auth', 'list'], 15_000));
  return {
    installed: true,
    version: at.version,
    loggedIn,
    plan: '',
    account: '',
    reason: '',
  };
}

export const opencode: AgentProvider = {
  id: 'opencode',
  name: OpenCode.NAME,
  short: OpenCode.NAME,
  bin: 'opencode',
  sessionEnv: '',
  can: {
    resume: true,
    images: false,
    commands: false,
    asks: false,
    migrate: false,
    fork: false,
  },
  input: {
    clearKey: 'C-u',
    clearAlways: false,
    clearUntilEmpty: true,
    pasteOver: 512,
    pastedCount: 'lines',
    exitCommand: '/exit',
    settleMs: 0,
    menuGuardMs: 300,
  },
  menuKeys: { prev: 'Left', next: 'Right', styled: true },
  isSid: OpenCode.isSid,
  availability: OpenCode.availability,
  availabilityAsync: OpenCode.availabilityAsync,
  detect,
  start: (c) => {
    const hookUrl = c.hookPort === null ? '' : `http://${c.hookHost}:${String(c.hookPort)}/api/hook`;
    return { command: OpenCode.command(c.sid, c.brain, hookUrl), gate: false, markStarted: true };
  },
  parseScreen: OpenCode.parseScreen,
  inputBoxText: OpenCode.inputBoxText,
  draftText: OpenCode.inputBoxText,
  resolveSid: (i) => {
    if (!i.running) return '';
    const hooked = hookSidFree(i.hookSid, i.claimed, OpenCode.isSid);
    if (hooked && hooked !== i.sid) return hooked;
    if (!OpenCode.isSid(i.sid) && i.started) return OpenCode.discover(i.folder, i.started, i.claimed);
    return '';
  },
  sameConversation: (_folder, recSid, sid) => recSid === sid,
  info: (sid) => OpenCode.info(sid),
  chat: (sid, _folder, limit) => OpenCode.chat(sid, limit),
  dialogue: (sid) => turnsOf(OpenCode.chat(sid, 40)),
  sessionFile: (sid) => OpenCode.sessionFile(sid),
  conversationStarted: OpenCode.conversationStarted,
  get recordsDir() {
    return OpenCode.dataDir();
  },
  history: (folder) => OpenCode.history(folder),
  recentFolders: () => OpenCode.recentFolders(),
  outside: (o) => ({
    records: OpenCode.outsideRecords(o.inPanel, {
      claimed: o.claimed,
      takeClaimedExact: o.takeClaimedExact === true,
      ps: o.ps ?? null,
    }).map((r) => ({ ...r })),
  }),
};
