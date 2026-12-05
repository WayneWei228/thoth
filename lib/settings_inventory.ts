import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as AlwaysOn from './always_on.ts';
import type { Runner } from './always_on.ts';
import * as Win from './always_on_windows.ts';

export type Where = 'state' | 'brain' | 'home' | 'agents' | 'units';

export interface SettingFile {
  where: Where;
  rel: string;
  what: string;
}

export const FILES: readonly SettingFile[] = [
  { where: 'state', rel: 'setup.json', what: 'setup: devices, their names, the brain, "Later" lists, network choices' },
  { where: 'state', rel: 'always-on.json', what: 'always-on: the power values from before it' },
  { where: 'state', rel: 'relay.json', what: 'relay (away from home) and the phone pairing' },
  { where: 'state', rel: 'relay.off.json', what: 'relay turned off by the user' },
  { where: 'state', rel: 'remote-enabled', what: 'remote access on' },
  { where: 'state', rel: 'remote-token', what: 'pairing token of the phone' },
  { where: 'state', rel: 'remote-tls/cert.pem', what: 'remote access certificate (the phone pins it)' },
  { where: 'state', rel: 'remote-tls/key.pem', what: 'remote access key' },
  { where: 'state', rel: 'peer-key.json', what: 'this computer key pair (peer links)' },
  { where: 'state', rel: 'peer-secret', what: 'peer secret' },
  { where: 'state', rel: 'peer-token', what: "token of the owner's other computers (peer links)" },
  {
    where: 'state',
    rel: 'brain-approved.json',
    what: 'the approved computers of the brain (a remove while off is seen)',
  },
  { where: 'state', rel: 'cloud-device.json', what: 'this computer identity at the cloud brain' },
  { where: 'state', rel: 'local-auth-key', what: 'Mac app Secure Enclave key reference (approvals)' },
  { where: 'state', rel: 'local-auth.json', what: 'the approval key the server trusts' },
  { where: 'brain', rel: 'devices.json', what: 'the brain: the devices it reads' },
  { where: 'brain', rel: 'token', what: 'the brain: its local token' },
  { where: 'home', rel: '.cc-brain/device.json', what: 'device agent identity (join command)' },
  { where: 'home', rel: '.claude/commands/panel.md', what: 'the /panel command for Claude Code' },
  { where: 'agents', rel: 'com.claudepanel.server.plist', what: 'service: the server at login' },
  { where: 'agents', rel: 'com.claudepanel.brain.plist', what: 'service: the brain at login' },
  { where: 'units', rel: 'claude-panel-server.service', what: 'service: the server at boot' },
  { where: 'units', rel: 'claude-panel-brain.service', what: 'service: the brain at boot' },
];

export const APP_KEYS: readonly string[] = [
  'ThothLook',
  'notices.needs',
  'notices.done',
  'notices.sound',
  'notices.badge',
  'detail.mode',
  'newSession.agent',
  'setupDoneSeen',
  'CCPanelLegacyDefaultsMigrated',
  'NSWindow Frame ClaudePanelMain',
  'NSSplitView Subview Frames ClaudePanelSplit',
  'NSWindow Frame ClaudePanelSetup',
];

export const LAYOUT_KEYS: ReadonlySet<string> = new Set(
  [
    'NSWindow Frame ClaudePanelMain',
    'NSSplitView Subview Frames ClaudePanelSplit',
    'NSWindow Frame ClaudePanelSetup',
  ].map((k) => `defaults.${k}`),
);

export interface Places {
  platform: string;
  home: string;
  state: string;
  brain: string;
  agent: string;
  appDomain: string;
  app: string;
  wsl: boolean;
  units: string;
  pmset: string;
}

const ne = (v: string | undefined): v is string => v !== undefined && v !== '';

export function places(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): Places {
  const home = ne(env['HOME']) ? env['HOME'] : os.homedir();
  return {
    platform,
    home,
    state: ne(env['CC_PANEL_HOME']) ? env['CC_PANEL_HOME'] : path.join(home, '.config', 'cc-panel'),
    brain: ne(env['CC_BRAIN_DIR']) ? env['CC_BRAIN_DIR'] : path.join(home, '.config', 'cc-brain'),
    agent: ne(env['CC_DEVICE_AGENT_FILE']) ? env['CC_DEVICE_AGENT_FILE'] : path.join(home, '.cc-brain', 'device.json'),
    appDomain: platform === 'darwin' ? 'com.claudepanel.app' : '',
    app: platform === 'darwin' ? path.join(home, 'Applications', 'Thoth.app') : '',
    wsl: platform === 'linux' && /microsoft/i.test(readOr('/proc/version')),
    units: path.join(
      ne(env['XDG_CONFIG_HOME']) ? env['XDG_CONFIG_HOME'] : path.join(home, '.config'),
      'systemd',
      'user',
    ),
    pmset: AlwaysOn.programs(env).pmset,
  };
}

function readOr(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export function fileOf(p: Places, f: SettingFile): string {
  switch (f.where) {
    case 'state':
      return path.join(p.state, f.rel);
    case 'brain':
      return path.join(p.brain, f.rel);
    case 'agents':
      return path.join(p.home, 'Library', 'LaunchAgents', f.rel);
    case 'units':
      return path.join(p.units, f.rel);
    case 'home':
      return f.rel === '.cc-brain/device.json' ? p.agent : path.join(p.home, f.rel);
  }
}

export function fingerprint(file: string): string {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(file);
  } catch {
    return 'missing';
  }
  if (st.isSymbolicLink()) return `link:${fs.readlinkSync(file)}`;
  if (!st.isFile()) return 'not a file';
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return `sha256:${hash} mode:${(st.mode & 0o777).toString(8)}`;
}

const SHOWN = /^(pmset|power|defaults|service|app)\./;

export function collect(p: Places, run: Runner): Record<string, string> {
  const out: Record<string, string> = {};
  const mac = p.platform === 'darwin';
  for (const f of FILES) {
    if (f.where === 'agents' && !mac) continue;
    if (f.where === 'units' && p.platform !== 'linux') continue;
    out[`file.${f.where}/${f.rel}`] = fingerprint(fileOf(p, f));
  }
  if (mac) {
    const deps = { run, pmset: p.pmset } as unknown as AlwaysOn.Deps;
    try {
      const v = AlwaysOn.readPower(deps);
      out['pmset.sleep (AC)'] = String(v.acSleep);
      out['pmset.sleep (battery)'] = String(v.batterySleep ?? null);
      out['pmset.autorestart'] = String(v.autorestart);
      out['pmset.disablesleep'] = String(v.disablesleep);
    } catch (e) {
      out['pmset.read'] = `failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    const uid = String(process.getuid?.() ?? 0);
    for (const label of ['com.claudepanel.server', 'com.claudepanel.brain']) {
      const r = run('/bin/launchctl', ['print', `gui/${uid}/${label}`]);
      out[`service.${label}`] = r.code === 0 ? 'loaded' : 'not loaded';
    }
    if (p.appDomain !== '') {
      for (const key of APP_KEYS) {
        const r = run('/usr/bin/defaults', ['read', p.appDomain, key]);
        out[`defaults.${key}`] = r.code === 0 ? r.stdout.trim().replace(/\s+/g, ' ') : 'missing';
      }
    }
    if (p.app !== '' && fs.existsSync(p.app)) {
      const r = run('/usr/bin/codesign', ['-d', '-r-', p.app]);
      const req = /designated => (.*)/.exec(`${r.stdout}\n${r.stderr}`)?.[1]?.trim();
      out['app.signing requirement'] = req ?? 'unsigned';
    }
  }
  if (p.wsl || p.platform === 'win32') {
    const deps = { run, platform: p.platform } as unknown as AlwaysOn.Deps;
    try {
      const v = Win.readWinPower(deps);
      for (const [k, x] of Object.entries(v))
        out[`power.${k}`] = x === null ? 'unknown' : `ac ${String(x.ac)} dc ${String(x.dc)}`;
    } catch (e) {
      out['power.read'] = `failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (p.wsl) {
      try {
        out['file.windows/.wslconfig'] = fingerprint(path.join(Win.windowsUser(deps).profile, '.wslconfig'));
      } catch (e) {
        out['file.windows/.wslconfig'] = `unreadable: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }
  return out;
}

const what = new Map(FILES.map((f) => [`file.${f.where}/${f.rel}`, f.what]));

export function differences(
  before: Record<string, string>,
  after: Record<string, string>,
  skip: ReadonlySet<string> = new Set(),
): string[] {
  const out: string[] = [];
  for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    if (skip.has(key)) continue;
    const b = before[key] ?? 'not checked';
    const a = after[key] ?? 'not checked';
    if (a === b) continue;
    const label = what.has(key) ? `${key} (${what.get(key) ?? ''})` : key;
    if (SHOWN.test(key)) out.push(`changed: ${label}: ${JSON.stringify(b)} -> ${JSON.stringify(a)}`);
    else if (b === 'missing') out.push(`new: ${label}`);
    else if (a === 'missing') out.push(`removed: ${label}`);
    else if (b.split(' mode:')[0] === a.split(' mode:')[0])
      out.push(`permissions changed: ${label}: ${b.split(' mode:')[1] ?? ''} -> ${a.split(' mode:')[1] ?? ''}`);
    else out.push(`changed: ${label}`);
  }
  return out;
}

export const SIGNING = 'app.signing requirement';

export function forDeploy(
  base: Record<string, string>,
  now: Record<string, string>,
  skip: ReadonlySet<string> = new Set(),
): { problems: string[]; warnings: string[] } {
  const adhoc = (base[SIGNING] ?? '').startsWith('cdhash');
  const firstApp = base[SIGNING] === undefined;
  const problems = differences(base, now, adhoc || firstApp ? new Set([...skip, SIGNING]) : skip);
  const warnings =
    adhoc && !skip.has(SIGNING) && base[SIGNING] !== now[SIGNING]
      ? [
          'the app is signed ad hoc, so macOS asks for its permissions (Accessibility, Screen Recording) again after this build; sign every build with one identity: scripts/signing-identity.sh',
        ]
      : [];
  if (problems.some((l) => l.includes(SIGNING)))
    problems.push(
      "macOS asks for the app's permissions again after a new signing requirement: scripts/signing-identity.sh",
    );
  return { problems, warnings };
}
