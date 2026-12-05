import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isWsl } from '../wsl.ts';

export interface BinEnv {
  env: NodeJS.ProcessEnv;
  wsl: boolean;
  home: string;
  platform: NodeJS.Platform;
  isExe: (file: string) => boolean;
}

const realIsExe = (file: string): boolean => {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

let wslOnce: boolean | null = null;
export const realBinEnv = (): BinEnv => ({
  env: process.env,
  wsl: (wslOnce ??= isWsl()),
  home: os.homedir(),
  platform: process.platform,
  isExe: realIsExe,
});

export function findBin(bin: string, b: BinEnv = realBinEnv()): string | null {
  if ((b.env['CC_SETUP_FAKE_MISSING'] ?? '').split(',').includes(bin)) return null;
  const win = b.platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const wsl = !win && b.wsl;
  const dirs = [...(b.env['PATH'] ?? '').split(win ? ';' : ':'), p.join(b.home, '.local', 'bin')].filter(
    (d) => d !== '' && !(wsl && d.startsWith('/mnt/')),
  );
  const exts = win ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of dirs)
    for (const ext of exts) {
      const file = p.join(dir, bin + ext);
      if (b.isExe(file)) return file;
    }
  return null;
}

export function binVersion(file: string, platform: NodeJS.Platform = process.platform): string | null {
  try {
    const out = execFileSync(file, ['--version'], {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return out.trim().split('\n')[0]?.trim() ?? '';
  } catch (error) {
    return failed(file, error, platform);
  }
}
const failed = (file: string, error: unknown, platform: NodeJS.Platform): string | null => {
  const code = (error as NodeJS.ErrnoException).code;
  return platform === 'win32' && /\.(cmd|bat)$/i.test(file) && (code === 'EINVAL' || code === 'ENOENT') ? '' : null;
};
export function binVersionAsync(
  file: string,
  platform: NodeJS.Platform = process.platform,
  run: typeof execFile = execFile,
): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      run(file, ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true }, (error, out) => {
        resolve(error ? failed(file, error, platform) : (out.trim().split('\n')[0]?.trim() ?? ''));
      });
    } catch (error) {
      resolve(failed(file, error, platform));
    }
  });
}
