import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isWin = (platform: NodeJS.Platform): boolean => platform === 'win32';
const W = path.win32;

export function pathParts(p: string, platform: NodeJS.Platform = process.platform): string[] {
  return p.split(isWin(platform) ? /[\\/]/ : '/').filter((s) => s !== '');
}

export function baseName(p: string, platform: NodeJS.Platform = process.platform): string {
  return pathParts(p, platform).at(-1) ?? '';
}

export function isUnder(p: string, root: string, platform: NodeJS.Platform = process.platform): boolean {
  if (root === '') return false;
  if (!isWin(platform)) return p === root || p.startsWith(root.endsWith('/') ? root : root + '/');
  const a = W.normalize(p).toLowerCase().replace(/\\+$/, '');
  const b = W.normalize(root).toLowerCase().replace(/\\+$/, '');
  return a === b || a.startsWith(b + '\\');
}

export function isTempFolder(
  folder: string,
  {
    platform = process.platform,
    tmp = os.tmpdir(),
    real = realTemp(tmp, platform),
  }: { platform?: NodeJS.Platform; tmp?: string; real?: string } = {},
): boolean {
  const roots = isWin(platform) ? [tmp, real] : ['/tmp', '/private/tmp'];
  return roots.some((r) => r !== '' && isUnder(folder, r, platform));
}

function realTemp(tmp: string, platform: NodeJS.Platform): string {
  if (!isWin(platform)) return '';
  try {
    return fs.realpathSync.native(tmp);
  } catch {
    return '';
  }
}

export function winSystemRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const drive = (env['SystemDrive'] ?? 'C:').replace(/[\\/]+$/, '');
  const fromEnv = ['SystemRoot', 'windir', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData']
    .map((k) => env[k] ?? '')
    .filter((v) => v !== '');
  const fixed = ['Windows', 'Program Files', 'Program Files (x86)', 'ProgramData'].map((d) => `${drive}\\${d}`);
  const hidden = ['$Recycle.Bin', 'System Volume Information', 'Recovery', 'Windows.old'].map((d) => `${drive}\\${d}`);
  return [...new Set([...fromEnv, ...fixed, ...hidden])];
}

const WIN_PRIVATE = ['AppData'];
const WIN_PRIVATE_OPEN = [['AppData', 'Local', 'Temp']];

export function winPrivate(p: string, home: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const temp = env['TEMP'] ?? '';
  const open =
    (temp !== '' && isUnder(p, temp, 'win32')) ||
    (home !== '' && WIN_PRIVATE_OPEN.some((parts) => isUnder(p, W.join(home, ...parts), 'win32')));
  if (open) return false;
  const moved = [env['APPDATA'] ?? '', env['LOCALAPPDATA'] ?? ''].filter((d) => d !== '');
  if (moved.some((d) => isUnder(p, d, 'win32'))) return true;
  if (home === '') return false;
  if (isUnder(p, home, 'win32') && /^ntuser\./i.test(W.basename(p))) return true;
  return WIN_PRIVATE.some((d) => isUnder(p, W.join(home, d), 'win32'));
}

const WIN_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(\..*)?$/i;

export function winOddPath(p: string): string {
  if (/^[\\/]{2}/.test(p)) return /^[\\/]{2}[.?][\\/]/.test(p) ? 'device path' : 'network path';
  const rest = /^[a-z]:/i.test(p) ? p.slice(2) : p;
  if (rest.includes(':')) return 'alternate data stream';
  for (const part of pathParts(rest, 'win32')) {
    if (/[. ]$/.test(part) && part !== '.' && part !== '..') return 'name ends in a dot or space';
    if (WIN_DEVICE.test(part)) return 'device name';
  }
  return '';
}

export function winDenyReason(p: string, home: string, env: NodeJS.ProcessEnv = process.env): string {
  const odd = winOddPath(p);
  if (odd) return odd;
  if (winSystemRoots(env).some((r) => isUnder(p, r, 'win32'))) return 'system folder';
  if (winPrivate(p, home, env)) return 'private folder';
  return '';
}

export function winLinkToNetwork(
  p: string,
  fsx: { lstat: (p: string) => { isSymbolicLink: () => boolean }; readlink: (p: string) => string } = {
    lstat: (x) => fs.lstatSync(x),
    readlink: (x) => fs.readlinkSync(x),
  },
  depth = 0,
): boolean {
  if (depth > 32) return true;
  if (!/^[a-z]:[\\/]/i.test(p)) return true;
  const parts = pathParts(p, 'win32');
  let cur = '';
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? '';
    cur = cur === '' ? `${part}\\` : W.join(cur, part);
    if (i === 0) continue;
    let link: boolean;
    try {
      link = fsx.lstat(cur).isSymbolicLink();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return !(code === 'ENOENT' || code === 'ENOTDIR');
    }
    if (!link) continue;
    let target: string;
    try {
      target = fsx.readlink(cur);
    } catch {
      return true;
    }
    const local = /^[a-z]:[\\/]/i.test(target);
    if (!local && (/^[\\/]/.test(target) || /^[a-z]:/i.test(target))) return true;
    const next = W.join(local ? target : W.dirname(cur), local ? '' : target, ...parts.slice(i + 1));
    return winLinkToNetwork(next, fsx, depth + 1);
  }
  return false;
}
