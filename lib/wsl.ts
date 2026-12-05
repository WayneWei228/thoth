import fs from 'node:fs';
import os from 'node:os';

export function isWsl(platform: string = process.platform, release: string = os.release(), procVersion?: string): boolean {
  if (platform !== 'linux') return false;
  if (/microsoft/i.test(release)) return true;
  let v = procVersion;
  if (v === undefined) {
    try { v = fs.readFileSync('/proc/version', 'utf8'); } catch { v = ''; }
  }
  return /microsoft/i.test(v);
}
