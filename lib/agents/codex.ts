import path from 'node:path';

import { stateHooks } from '../claude_args.ts';
import * as Codex from '../codex.ts';
import { accountHash, jwtClaims, located } from './detect.ts';
import { probeCodex } from './probe.ts';
import { readingOf } from './quota.ts';
import { hookSidFree, turnsOf } from './turns.ts';
import type { AgentProvider, DetectIo, Detection } from './types.ts';

const SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const isUuid = (s: string): boolean => SID.test(s);

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

async function detect(io: DetectIo): Promise<Detection> {
  const at = await located(
    io,
    'codex',
    'Codex',
    'Install it with: npm install -g @openai/codex, then run: codex login',
  );
  if (!('file' in at)) return at;
  const { version } = at;
  const home = str(io.env['CODEX_HOME']) || path.join(io.home, '.codex');
  let j: Record<string, unknown> = {};
  try {
    j = obj(JSON.parse(io.read(path.join(home, 'auth.json')) ?? ''));
  } catch {}
  const tokens = obj(j['tokens']);
  const claims = jwtClaims(tokens['id_token']);
  const auth = obj(claims['https://api.openai.com/auth']);
  const key = str(j['OPENAI_API_KEY']) || str(io.env['OPENAI_API_KEY']);
  const chatgpt = str(tokens['id_token']) !== '' || str(tokens['access_token']) !== '';
  const loggedIn = chatgpt || key !== '';
  const id = str(auth['chatgpt_account_id']) || str(tokens['account_id']);
  return {
    installed: true,
    version,
    loggedIn,
    plan: chatgpt ? str(auth['chatgpt_plan_type']) : key ? 'api key' : '',
    account: chatgpt && id ? accountHash(`codex:${id}`) : '',
    reason: loggedIn ? '' : 'Codex is installed but not signed in. Run: codex login',
  };
}

export const codex: AgentProvider = {
  id: 'codex',
  name: 'Codex',
  short: 'Codex',
  bin: 'codex',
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
    clearKey: 'C-u',
    clearAlways: false,
    clearUntilEmpty: false,
    pasteOver: Number.POSITIVE_INFINITY,
    pastedCount: 'newlines',
    exitCommand: '/quit',
    settleMs: 8000,
    menuGuardMs: 0,
  },
  availability: Codex.availability,
  availabilityAsync: Codex.availabilityAsync,
  probeQuota: async (io) => {
    const bin = io.which('codex');
    return bin === null
      ? { status: 'unknown', remaining_percent: null, resets_at: null }
      : readingOf(await probeCodex({ bin }));
  },
  detect,
  start: (c) => {
    const hooks = c.hookPort === null ? null : stateHooks(c.hookPort, Codex.STATE_EVENTS, Codex.hookShell());
    return { command: Codex.command(c.sid, c.brain, hooks), gate: false, markStarted: true };
  },
  parseScreen: Codex.parseScreen,
  inputBoxText: Codex.inputBoxText,
  received: Codex.received,
  resolveSid: (i) => {
    if (!i.running || isUuid(i.sid)) return '';
    const hooked = hookSidFree(i.hookSid, i.claimed, isUuid);
    if (hooked) return hooked;
    return i.started ? Codex.discover(i.folder, i.started, new Set(i.claimed)) : '';
  },
  sameConversation: (_folder, recSid, sid) => recSid === sid,
  info: (sid) => Codex.info(sid),
  chat: (sid, _folder, limit) => Codex.chat(sid, limit),
  dialogue: (sid) => turnsOf(Codex.chat(sid, 40)),
  sessionFile: (sid) => Codex.rolloutFile(sid),
  recordsDir: '~/.codex/sessions',
  history: (folder) => Codex.history(folder),
  outside: (o) => ({ records: Codex.outsideRecords(o.inPanel, { ps: o.ps ?? null }).map((r) => ({ ...r })) }),
};
