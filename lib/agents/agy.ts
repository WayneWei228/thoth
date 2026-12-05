import path from 'node:path';

import * as Agy from '../agy.ts';
import { agyHookEnv } from '../agy_hooks.ts';
import { located } from './detect.ts';
import { hookSidFree, turnsOf } from './turns.ts';
import type { AgentProvider, DetectIo, Detection } from './types.ts';

const SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const isUuid = (s: string): boolean => SID.test(s);

const SIGN_IN = 'Run agy and sign in with Google.';
const MODEL_ROW = /^\S+\t\S/m;

async function detect(io: DetectIo): Promise<Detection> {
  const at = await located(
    io,
    'agy',
    Agy.NAME,
    `Install it with: ${Agy.INSTALL} (or: curl -fsSL https://antigravity.google/cli/install.sh | bash)`,
  );
  if (!('file' in at)) return at;
  const models = await io.run(at.file, ['models'], 15_000);
  const loggedIn = models === null ? null : MODEL_ROW.test(models);
  return {
    installed: true,
    version: at.version,
    loggedIn,
    plan: '',
    account: '',
    reason: loggedIn === false ? `${Agy.NAME} is installed but not signed in. ${SIGN_IN}` : '',
  };
}

export const agy: AgentProvider = {
  id: 'agy',
  name: Agy.NAME,
  short: Agy.NAME,
  bin: 'agy',
  sessionEnv: '',
  can: {
    resume: true,
    images: false,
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
    clearUntilEmpty: true,
    pasteOver: 0,
    pastedCount: 'lines',
    exitCommand: '/exit',
    settleMs: 0,
    menuGuardMs: 0,
  },
  availability: Agy.availability,
  availabilityAsync: Agy.availabilityAsync,
  detect,
  start: (c) => {
    const env = agyHookEnv(c, { geminiDir: Agy.geminiDir() });
    const envPrefix = env.length > 0 ? `env ${env.join(' ')} ` : '';
    return { command: Agy.command(c.sid, '', envPrefix), gate: false, markStarted: true };
  },
  parseScreen: Agy.parseScreen,
  inputBoxText: Agy.inputBoxText,
  resolveSid: (i) => {
    if (!i.running) return '';
    const hooked = hookSidFree(i.hookSid, i.claimed, isUuid);
    if (hooked && hooked !== i.sid) return hooked;
    if (!isUuid(i.sid) && i.started) return Agy.discover(i.folder, i.started, i.claimed);
    return '';
  },
  sameConversation: (_folder, recSid, sid) => recSid === sid,
  info: (sid) => Agy.info(sid),
  chat: (sid, _folder, limit) => Agy.chat(sid, limit),
  dialogue: (sid) => turnsOf(Agy.chat(sid, 40)),
  sessionFile: (sid) => Agy.sessionFile(sid),
  get recordsDir() {
    return path.join(Agy.stateDir(), 'brain');
  },
  history: (folder) => Agy.history(folder),
  outside: (o) => ({
    records: Agy.outsideRecords(o.inPanel, { claimed: o.claimed, ps: o.ps ?? null }).map((r) => ({ ...r })),
  }),
};
