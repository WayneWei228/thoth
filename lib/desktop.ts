import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { powershellArgs, powershellExe } from './procs.ts';

const W = path.win32;
export type Command = [string, string[], boolean?];

export const PICK_FOLDER_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }',
  '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
  "$d.Description = 'Choose a project folder for Claude Code'",
  '$d.ShowNewFolderButton = $true',
  'if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }',
].join('\n');

export function pickFolderCommand(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Command | null {
  if (platform === 'darwin')
    return ['osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose a project folder for Claude Code")']];
  if (platform === 'win32') return [powershellExe(env), ['-STA', ...powershellArgs(PICK_FOLDER_SCRIPT)]];
  return null;
}

export function pickedFolder(out: string, platform: NodeJS.Platform = process.platform): string {
  const s = out.trim();
  if (platform === 'win32') return /^[a-z]:\\$/i.test(s) ? s : s.replace(/[\\/]+$/, '');
  return s === '/' ? s : s.replace(/\/$/, '');
}

export function vscodeExe(env: NodeJS.ProcessEnv, exists: (p: string) => boolean): string | null {
  const roots = [
    env['LOCALAPPDATA'] === undefined ? '' : W.join(env['LOCALAPPDATA'], 'Programs'),
    env['ProgramFiles'] ?? '',
    env['ProgramFiles(x86)'] ?? '',
  ].filter((r) => r !== '');
  return roots.map((r) => W.join(r, 'Microsoft VS Code', 'Code.exe')).find((p) => exists(p)) ?? null;
}

export function revealCommand(
  folder: string,
  app: unknown,
  {
    platform = process.platform,
    env = process.env,
    exists = fs.existsSync,
  }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; exists?: (p: string) => boolean } = {},
): Command {
  if (platform === 'win32') {
    if (app === 'code') {
      const exe = vscodeExe(env, exists);
      if (exe === null) throw new Error('VS Code is not installed on this computer');
      return [exe, [folder]];
    }
    if (folder.includes('"')) throw new Error('Bad folder name');
    return [W.join(env['SystemRoot'] ?? 'C:\\Windows', 'explorer.exe'), [`/select,"${folder}"`], true];
  }
  return ['open', app === 'code' ? ['-a', 'Visual Studio Code', folder] : [folder]];
}

export function launchEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([k]) => !/^(CC_PANEL_|CC_BRAIN_|THOTH_)/i.test(k) && k.toUpperCase() !== 'ELECTRON_RUN_AS_NODE',
    ),
  );
}

export function launch([cmd, args, verbatim = false]: Command): void {
  const child = spawn(cmd, args, {
    detached: true,
    stdio: 'ignore',
    env: launchEnv(),
    windowsVerbatimArguments: verbatim,
  });
  child.on('error', () => {});
  child.unref();
}

const SYSTEM_SID = '*S-1-5-18';

export function privateDirArgs(dir: string, sid: string): string[] {
  if (!/^S-1-\d+(-\d+)+$/.test(sid)) throw new Error(`bad SID ${JSON.stringify(sid)}`);
  return [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '/grant:r', `${SYSTEM_SID}:(OI)(CI)F`, '/Q'];
}

export function parseWhoamiSid(out: string): string {
  return /"(S-1-\d+(?:-\d+)+)"/.exec(out)?.[1] ?? '';
}

const system32 = (exe: string): string => W.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', exe);

export type Run = (cmd: string, args: string[]) => string;
const runSync: Run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 10_000, windowsHide: true });

export function protectDirs(
  dirs: readonly string[],
  {
    platform = process.platform,
    run = runSync,
    exists = fs.existsSync,
    create = [],
    mkdir = (d: string) => fs.mkdirSync(d, { recursive: true }),
  }: {
    platform?: NodeJS.Platform;
    run?: Run;
    exists?: (p: string) => boolean;
    create?: readonly string[];
    mkdir?: (p: string) => void;
  } = {},
): string {
  if (platform !== 'win32') return '';
  for (const d of create) {
    try {
      if (!exists(d)) mkdir(d);
    } catch {}
  }
  const todo = dirs.filter((d) => exists(d));
  if (todo.length === 0) return '';
  let sid = '';
  try {
    sid = parseWhoamiSid(run(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh']));
  } catch {}
  const errors: string[] = [];
  for (const dir of todo) {
    try {
      const args = privateDirArgs(dir, sid);
      run(system32('icacls.exe'), [dir, '/reset', '/Q']);
      run(system32('icacls.exe'), args);
    } catch (error) {
      errors.push(`${dir}: ${error instanceof Error ? error.message.trim() : String(error)}`);
    }
  }
  return errors.join('; ');
}
