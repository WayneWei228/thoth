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

export function trustFolder(o: { folder: string; workRoot: string; configFile?: string }): 'trusted' | 'already' {
  const given = o.configFile ?? claudeConfigFile();
  let configFile = given;
  try {
    configFile = fs.realpathSync(given);
  } catch {}
  const real = allowedFolder(o.folder, o.workRoot);
  let text: string;
  let mode = 0o600;
  try {
    text = fs.readFileSync(configFile, 'utf8');
    mode = fs.statSync(configFile).mode & 0o777;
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
  if (!isObject(config)) throw new Error(`${configFile} is not a JSON object: not changed`);
  const projects = config['projects'] ?? {};
  if (!isObject(projects)) throw new Error(`${configFile}: "projects" is not an object: not changed`);
  const entry = projects[real] ?? {};
  if (!isObject(entry)) throw new Error(`${configFile}: the entry of ${real} is not an object: not changed`);
  if (entry['hasTrustDialogAccepted'] === true) return 'already';
  const next = { ...config, projects: { ...projects, [real]: { ...entry, hasTrustDialogAccepted: true } } };
  const tmp = `${configFile}.thoth-${String(process.pid)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, configFile);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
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
