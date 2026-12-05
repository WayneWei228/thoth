import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { STATE_FILE as ALWAYS_ON_FILE } from './always_on.ts';

export interface Facts {
  alwaysOn: boolean;
  serviceInstalled: boolean;
  serviceDir: string | null;
  commandDir: string | null;
  appDir: string;
}

export type Decision =
  { action: 'spawn'; dir: string } | { action: 'launchd'; message: string } | { action: 'none'; message: string };

export function decide(f: Facts): Decision {
  if (f.serviceInstalled) {
    return {
      action: 'launchd',
      message: `The Thoth service (launchd) runs the server from ${f.serviceDir ?? 'its install folder'}. Asking it to start.`,
    };
  }
  if (f.alwaysOn) {
    return {
      action: 'none',
      message:
        'This Mac is kept on (thoth always-on): the Thoth service runs its server, not the app. The service is not installed. In the Terminal app run: thoth always-on',
    };
  }
  if (f.commandDir !== null && f.commandDir !== f.appDir) {
    return {
      action: 'none',
      message: `This app is from ${f.appDir}, but Thoth is installed in ${f.commandDir}. The app does not start old code. Quit it and open the app that the installer built, or run: thoth start`,
    };
  }
  return { action: 'spawn', dir: f.appDir };
}

const SUFFIX = /^[A-Za-z0-9_-]+$/;

export function serviceLabel(env: NodeJS.ProcessEnv): string | null {
  const test = (env['CC_PANEL_INSTANCE'] ?? '') !== '';
  if (!test) return 'com.claudepanel.server';
  const s = env['CC_SERVICES_TEST_SUFFIX'] ?? '';
  return SUFFIX.test(s) ? `com.claudepanel.server.${s}` : null;
}

function plistPath(env: NodeJS.ProcessEnv, label: string): string {
  return path.join(env['HOME'] ?? '', 'Library', 'LaunchAgents', `${label}.plist`);
}

const alwaysOnSet = (home: string): boolean => fs.existsSync(path.join(home, ALWAYS_ON_FILE));

function plistDir(file: string): string | null {
  try {
    const m = /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(fs.readFileSync(file, 'utf8'));
    return m?.[1] !== undefined && m[1] !== ''
      ? m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      : null;
  } catch {
    return null;
  }
}

function commandDir(env: NodeJS.ProcessEnv): string | null {
  const test = (env['CC_PANEL_INSTANCE'] ?? '') !== '';
  const cmd = env['CC_THOTH_COMMAND'] ?? (test ? '' : path.join(env['HOME'] ?? '', '.local', 'bin', 'thoth'));
  if (cmd === '') return null;
  try {
    return path.dirname(path.dirname(fs.realpathSync(cmd)));
  } catch {
    return null;
  }
}

function sameAs(cmdDir: string | null, appDir: string): string | null {
  if (cmdDir === null) return null;
  try {
    return fs.realpathSync(appDir) === cmdDir ? appDir : cmdDir;
  } catch {
    return cmdDir;
  }
}

export function readFacts(env: NodeJS.ProcessEnv, appDir: string, platform: NodeJS.Platform = process.platform): Facts {
  const base = platform === 'win32' ? (env['USERPROFILE'] ?? os.homedir()) : (env['HOME'] ?? os.homedir());
  const home = env['CC_PANEL_HOME'] ?? path.join(base, '.config', 'cc-panel');
  const label = serviceLabel(env);
  const plist = label === null ? null : plistPath(env, label);
  const installed = plist !== null && fs.existsSync(plist);
  return {
    alwaysOn: alwaysOnSet(home),
    serviceInstalled: installed,
    serviceDir: installed && plist ? plistDir(plist) : null,
    commandDir: sameAs(commandDir(env), appDir),
    appDir,
  };
}

export type Run = (cmd: string, args: readonly string[]) => number;

export function askLaunchd(run: Run, uid: number, label: string): 'started' | 'stopped' | 'failed' {
  const job = `gui/${String(uid)}/${label}`;
  if (run('/bin/launchctl', ['print', job]) !== 0) return 'stopped';
  return run('/bin/launchctl', ['kickstart', job]) === 0 ? 'started' : 'failed';
}
