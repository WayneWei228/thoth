import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { bundledPython, findPythonWith, resolveCandidate, type Runner } from './win_tasks.ts';

export interface PythonCmd {
  cmd: string;
  args: string[];
  display: string;
}

const cmdOf = (cmd: string, args: string[]): PythonCmd => ({ cmd, args, display: [cmd, ...args].join(' ') });

export function whereOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const where = path.win32.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'where.exe');
  try {
    const out = execFileSync(where, [`$PATH:${name}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
      windowsHide: true,
      env,
    });
    const first = out.split(/\r?\n/)[0] ?? '';
    return first === '' ? null : first;
  } catch {
    return null;
  }
}

const programs = new Map<string, { path: string | null; at: number }>();

export function programPath(name: string, platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== 'win32') return name;
  const known = programs.get(name);
  if (known === undefined || (known.path === null && Date.now() - known.at > 60_000))
    programs.set(name, { path: whereOnPath(name), at: Date.now() });
  return programs.get(name)?.path ?? null;
}

export function pickPython(
  platform: NodeJS.Platform,
  run: Runner,
  resolve: (name: string) => string | null = (n) => whereOnPath(n),
): PythonCmd | null {
  if (platform !== 'win32') return cmdOf('python3', []);
  const full = new Map<string, string | null>();
  const at = (name: string): string | null => {
    if (!full.has(name)) full.set(name, resolveCandidate(name, resolve));
    return full.get(name) ?? null;
  };
  const found = findPythonWith((c, a) => {
    const exe = at(c);
    return exe === null ? null : run(exe, a);
  }, bundledPython(process.env));
  if (found === null) return null;
  const [name = 'python', ...args] = found.cmd;
  const exe = at(name);
  return exe === null ? null : { cmd: exe, args, display: [name, ...args].join(' ') };
}

function runOnce(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 2000,
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

let picked: PythonCmd | null | undefined;
let pickedAt = 0;

export function findPython(): PythonCmd | null {
  if (picked === undefined || (picked === null && Date.now() - pickedAt > 60_000)) {
    picked = pickPython(process.platform, runOnce);
    pickedAt = Date.now();
  }
  return picked;
}

export function python(): PythonCmd {
  if (process.platform !== 'win32') return findPython() ?? cmdOf('python3', []);
  return (
    findPython() ?? {
      ...cmdOf(path.win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'py.exe'), ['-3']),
      display: 'py -3',
    }
  );
}

export function pyArgs(rest: readonly string[]): [string, string[]] {
  const p = python();
  return [p.cmd, [...p.args, ...rest]];
}
