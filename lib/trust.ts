import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isInside } from './remote_new.ts';

export function claudeConfigFile(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const dir = env['CLAUDE_CONFIG_DIR'] ?? '';
  return path.join(dir || home, '.claude.json');
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function allowedFolder(folder: string, workRoot: string): string {
  try {
    if (!path.isAbsolute(folder)) throw new Error('relative');
    const real = fs.realpathSync(folder);
    const root = fs.realpathSync(workRoot);
    if (real === root || !isInside(real, root) || !fs.statSync(real).isDirectory()) throw new Error('outside');
    return real;
  } catch {
    throw new Error(`${folder} is not a folder this computer made for a remote session`);
  }
}

function readObject(file: string, what: string): { config: Record<string, unknown>; mode: number } {
  let text: string;
  let mode = 0o600;
  try {
    text = fs.readFileSync(file, 'utf8');
    mode = fs.statSync(file).mode & 0o777;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    text = '{}';
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    config = null;
  }
  if (!isObject(config)) throw new Error(`${what} is not a JSON object: not changed`);
  return { config, mode };
}

function writeAtomic(file: string, value: unknown, mode: number): void {
  const tmp = `${file}.thoth-${String(process.pid)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const realOr = (file: string): string => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

export function trustFolder(o: { folder: string; workRoot: string; configFile?: string }): 'trusted' | 'already' {
  const configFile = realOr(o.configFile ?? claudeConfigFile());
  const real = allowedFolder(o.folder, o.workRoot);
  const { config, mode } = readObject(configFile, configFile);
  const projects = config['projects'] ?? {};
  if (!isObject(projects)) throw new Error(`${configFile}: "projects" is not an object: not changed`);
  const entry = projects[real] ?? {};
  if (!isObject(entry)) throw new Error(`${configFile}: the entry of ${real} is not an object: not changed`);
  if (entry['hasTrustDialogAccepted'] === true) return 'already';
  writeAtomic(
    configFile,
    { ...config, projects: { ...projects, [real]: { ...entry, hasTrustDialogAccepted: true } } },
    mode,
  );
  return 'trusted';
}

function ownFolder(folder: string): string[] {
  try {
    if (!path.isAbsolute(folder)) throw new Error('relative');
    const real = fs.realpathSync(folder);
    if (!fs.statSync(real).isDirectory()) throw new Error('not a folder');
    return [...new Set([path.resolve(folder), real])];
  } catch {
    throw new Error(`${folder} is not a folder`);
  }
}

export function trustAgyFolder(o: { folder: string; workRoot: string; settingsFile: string }): 'trusted' | 'already' {
  return addAgyWorkspace([allowedFolder(o.folder, o.workRoot)], o.settingsFile);
}

export function trustOwnAgyFolder(o: { folder: string; settingsFile: string }): 'trusted' | 'already' {
  return addAgyWorkspace(ownFolder(o.folder), o.settingsFile);
}

function addAgyWorkspace(folders: string[], file: string): 'trusted' | 'already' {
  const settingsFile = realOr(file);
  const { config, mode } = readObject(settingsFile, settingsFile);
  const list = config['trustedWorkspaces'] ?? [];
  if (!Array.isArray(list)) throw new Error(`${settingsFile}: "trustedWorkspaces" is not a list: not changed`);
  const missing = folders.filter((f) => !list.includes(f));
  if (missing.length === 0) return 'already';
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  writeAtomic(settingsFile, { ...config, trustedWorkspaces: [...(list as unknown[]), ...missing] }, mode);
  return 'trusted';
}

export function isTrusted(folder: string, configFile: string = claudeConfigFile()): boolean {
  let projects: unknown;
  try {
    const config: unknown = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    projects = isObject(config) ? config['projects'] : null;
  } catch {
    return false;
  }
  if (!isObject(projects) || folder === '') return false;
  let dir: string;
  try {
    dir = fs.realpathSync(folder);
  } catch {
    return false;
  }
  for (;;) {
    const entry = projects[dir];
    if (isObject(entry) && entry['hasTrustDialogAccepted'] === true) return true;
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

export function trustBeforeStart(
  p: { name: string; trustOwnFolder?: (folder: string) => 'trusted' | 'already' },
  folder: string,
  log: (line: string) => void,
): void {
  if (!p.trustOwnFolder) return;
  try {
    if (p.trustOwnFolder(folder) === 'trusted') log(`new session: ${folder} is now trusted by ${p.name}`);
  } catch (e) {
    log(`new session: ${folder} not marked trusted for ${p.name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
