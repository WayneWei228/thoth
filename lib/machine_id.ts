import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';

export interface MachineIo {
  run: (cmd: string, args: string[]) => string;
  read: (file: string) => string;
}

const realIo: MachineIo = {
  run: (cmd, args) => {
    try {
      return execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '';
    }
  },
  read: (file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return '';
    }
  },
};

export function machineId(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
  io: MachineIo = realIo,
): string {
  let raw = env['CC_MACHINE_ID'] ?? '';
  if (raw === '' && platform === 'darwin')
    raw =
      /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(
        io.run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']),
      )?.[1] ?? '';
  else if (raw === '' && platform === 'win32')
    raw =
      /MachineGuid\s+REG_SZ\s+(\S+)/.exec(
        io.run(`${env['SystemRoot'] ?? String.raw`C:\Windows`}\\System32\\reg.exe`, [
          'query',
          String.raw`HKLM\SOFTWARE\Microsoft\Cryptography`,
          '/v',
          'MachineGuid',
        ]),
      )?.[1] ?? '';
  else if (raw === '')
    for (const f of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      raw = io.read(f).trim();
      if (raw !== '') break;
    }
  return raw === '' ? '' : crypto.createHash('sha256').update(`cc-brain-machine:${raw}`).digest('hex').slice(0, 32);
}
