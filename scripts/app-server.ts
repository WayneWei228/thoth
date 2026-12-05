import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { askLaunchd, decide, readFacts, serviceLabel } from '../lib/server_owner.ts';

const appDir = process.argv[2] ?? '';
if (appDir === '') {
  process.stderr.write('usage: node scripts/app-server.ts <app server folder>\n');
  process.exit(2);
}
const env = { ...process.env, HOME: process.env['HOME'] ?? os.homedir() };
const d = decide(readFacts(env, appDir));
let out: object = d;
if (d.action === 'launchd') {
  const label = serviceLabel(env) ?? '';
  const run = (cmd: string, args: readonly string[]): number => spawnSync(cmd, args, { stdio: 'ignore' }).status ?? 1;
  const r = askLaunchd(run, os.userInfo().uid, label);
  if (r === 'stopped') {
    out = { action: 'none', message: 'The Thoth service is stopped. In the Terminal app run: thoth start' };
  } else if (r === 'failed') {
    out = {
      action: 'none',
      message: `The Thoth service (${label}) is installed, but launchd did not start it. In the Terminal app run: thoth doctor`,
    };
  }
}
process.stdout.write(`${JSON.stringify(out)}\n`);
