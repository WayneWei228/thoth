import fs from 'node:fs';
import path from 'node:path';

import nodePty from 'node-pty';

import type { Pty, SpawnOpts } from './core.ts';
import { commandName } from './winprocs.ts';

export interface ShellCommand {
  file: string;
  args: string[];
}

export function gitBashCandidates(
  env: Record<string, string | undefined>,
  exists: (file: string) => boolean,
): string[] {
  const w = path.win32;
  const get = (k: string): string => {
    const key = Object.keys(env).find((x) => x.toLowerCase() === k.toLowerCase());
    return key === undefined ? '' : (env[key] ?? '');
  };
  const out: string[] = [];
  const explicit = get('CLAUDE_CODE_GIT_BASH_PATH').trim();
  if (explicit) out.push(explicit);
  for (const dir of get('PATH').split(';')) {
    const d = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!d || !exists(w.join(d, 'git.exe'))) continue;
    const base = w.basename(d).toLowerCase();
    const parent = w.dirname(d);
    if (base === 'cmd') out.push(w.join(parent, 'bin', 'bash.exe'));
    else if (base === 'bin' && w.basename(parent).toLowerCase() === 'mingw64')
      out.push(w.join(w.dirname(parent), 'bin', 'bash.exe'));
    else if (base === 'bin') out.push(w.join(d, 'bash.exe'));
  }
  for (const root of [get('ProgramFiles'), get('ProgramW6432'), get('ProgramFiles(x86)')])
    if (root) out.push(w.join(root, 'Git', 'bin', 'bash.exe'));
  const local = get('LOCALAPPDATA');
  if (local) out.push(w.join(local, 'Programs', 'Git', 'bin', 'bash.exe'));
  return [...new Set(out)];
}

export function shellCommand(
  opts: { shell: string; command: string[] },
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  exists: (file: string) => boolean,
): ShellCommand {
  let file = opts.shell;
  if (!file) {
    if (platform === 'win32') {
      const bash = gitBashCandidates(env, exists).find((f) => exists(f));
      if (bash === undefined)
        throw new Error(
          'Git Bash not found: install Git for Windows (https://git-scm.com/download/win) or set CLAUDE_CODE_GIT_BASH_PATH',
        );
      file = bash;
    } else file = (env['SHELL'] ?? '').trim() || '/bin/sh';
  }
  const [first, ...rest] = opts.command;
  if (first !== undefined && rest.length > 0) return { file: first, args: rest };
  if (first !== undefined) return { file, args: ['-c', first] };
  if (platform === 'win32') return { file, args: ['--login', '-i'] };
  return { file, args: ['-l'] };
}

export function spawnPty(o: SpawnOpts): Pty {
  if (!fs.existsSync(o.cwd)) throw new Error(`no such folder: ${o.cwd}`);
  const cmd = shellCommand(o, process.platform, process.env, (f) => fs.existsSync(f));
  const pty = nodePty.spawn(cmd.file, cmd.args, {
    name: 'xterm-256color',
    cols: o.cols,
    rows: o.rows,
    cwd: o.cwd,
    env: o.env,
  });
  return Object.assign(pty, { shellName: commandName(cmd.file) });
}
