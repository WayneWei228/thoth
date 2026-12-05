import path from 'node:path';

import * as Omp from '../omp.ts';
import { located } from './detect.ts';
import { hookSidFree, turnsOf } from './turns.ts';
import type { AgentProvider, DetectIo, Detection } from './types.ts';

const SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const isUuid = (s: string): boolean => SID.test(s);

async function detect(io: DetectIo): Promise<Detection> {
  const at = await located(io, 'omp', 'oh-my-pi', 'Install it with: curl -fsSL https://omp.sh/install | sh');
  if (!('file' in at)) return at;
  const { version } = at;
  const dir = (io.env['PI_CODING_AGENT_DIR'] ?? '') || path.join(io.home, '.omp', 'agent');
  const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY'];
  const loggedIn = io.exists(path.join(dir, 'agent.db')) || keys.some((k) => (io.env[k] ?? '') !== '');
  return {
    installed: true,
    version,
    loggedIn,
    plan: '',
    account: '',
    reason: loggedIn ? '' : 'oh-my-pi is installed but not signed in. Run omp and sign in.',
  };
}

export const omp: AgentProvider = {
  id: 'omp',
  name: 'oh-my-pi',
  short: 'oh-my-pi',
  bin: 'omp',
  sessionEnv: '',
  can: {
    resume: true,
    images: true,
    commands: false,
    asks: false,
    transcript: false,
    migrate: false,
    folderTrust: false,
    fork: false,
  },
  input: {
    clearKey: 'C-c',
    clearAlways: false,
    clearUntilEmpty: false,
    pasteOver: Number.POSITIVE_INFINITY,
    pastedCount: 'newlines',
    exitCommand: '/exit',
    settleMs: 0,
    menuGuardMs: 500,
  },
  availability: Omp.availability,
  availabilityAsync: Omp.availabilityAsync,
  detect,
  start: (c) => {
    const hookUrl = c.hookPort === null ? '' : `http://${c.hookHost}:${String(c.hookPort)}/api/hook`;
    return { command: Omp.command(c.sid, c.brain, hookUrl), gate: hookUrl !== '', markStarted: true };
  },
  parseScreen: Omp.parseScreen,
  inputBoxText: Omp.inputBoxText,
  pasteDialog: Omp.pasteDialog,
  noteSessionFile: Omp.noteFile,
  resolveSid: (i) => {
    if (!i.running) return '';
    const hooked = hookSidFree(i.hookSid, i.claimed, isUuid);
    if (hooked && hooked !== i.sid) return hooked;
    if (!isUuid(i.sid) && i.started) return Omp.discover(i.folder, i.started, new Set(i.claimed));
    return '';
  },
  sameConversation: (_folder, recSid, sid) => recSid === sid,
  info: (sid) => Omp.info(sid),
  chat: (sid, _folder, limit) => Omp.chat(sid, limit),
  dialogue: (sid) => turnsOf(Omp.chat(sid, 40)),
  sessionFile: (sid) => Omp.sessionFile(sid),
  recordsDir: '~/.omp/agent/sessions',
  history: (folder) => Omp.history(folder),
  outside: (o) => ({
    records: Omp.outsideRecords(o.inPanel, { claimed: o.claimed, ps: o.ps ?? null }).map((r) => ({ ...r })),
  }),
};
