import fs from 'node:fs';
import os from 'node:os';

import * as Argv from './argv.ts';
import { daemonEnv } from './client.ts';
import { Mux } from './core.ts';
import { shellCommand, spawnPty } from './pty.ts';
import { serve } from './server.ts';
import { msysPsPath, WinProcesses, winReaders } from './winprocs.ts';

function winProcesses(): WinProcesses | null {
  try {
    const bash = shellCommand({ shell: '', command: [] }, 'win32', process.env, (f) => fs.existsSync(f)).file;
    return new WinProcesses(winReaders(msysPsPath(bash)));
  } catch {
    return null;
  }
}

const FIRST_SESSION_MS = 10_000;
const FLUSH_MS = 1000;
const KILL_GRACE_MS = Number(process.env['THOTH_MUX_KILL_GRACE_MS'] ?? '') || 2000;

const { socket } = Argv.globalArgs(process.argv.slice(2));
process.chdir(os.homedir());
const env: Record<string, string> = {};
for (const [k, v] of Object.entries(daemonEnv(process.env))) if (v !== undefined) env[k] = v;

const procs = process.platform === 'win32' ? winProcesses() : null;
const mux = new Mux(spawnPty, env, {
  killGraceMs: KILL_GRACE_MS,
  ...(procs
    ? {
        foreground: (pid: number, shell: string) => procs.name(pid, shell),
        freshForeground: (pids: number[]) => procs.fresh(pids),
      }
    : {}),
});
let server: Awaited<ReturnType<typeof serve>> | null = null;
let hadSession = false;
let exiting = false;
const exit = (): void => {
  if (exiting) return;
  exiting = true;
  mux.killAll();
  procs?.stop();
  const done = (): void => {
    void mux.settled(true).then(() => process.exit(0));
  };
  setTimeout(done, FLUSH_MS + KILL_GRACE_MS);
  void Promise.all([server?.close(), mux.settled()]).then(done);
};
const check = (): void => {
  if (!mux.empty) hadSession = true;
  else if (hadSession) exit();
};
mux.onEmpty = check;
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, exit);

try {
  server = await serve(mux, socket, check);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
setTimeout(() => {
  if (mux.empty) exit();
}, FIRST_SESSION_MS).unref();
