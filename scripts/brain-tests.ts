import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let child: ChildProcess | undefined;
let signals = 0;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(sig, () => {
    signals += 1;
    child?.kill(signals > 1 ? 'SIGKILL' : sig);
  });
const folder = process.argv[2] ?? 'brain/tests';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thoth-brain-test-'));
const home = path.join(dir, 'home');
const tmp = path.join(dir, 'tmp');
fs.mkdirSync(home);
fs.mkdirSync(tmp);
// eslint-disable-next-line sonarjs/no-os-command-from-path -- python3 from the user's PATH, as before
child = spawn('python3', ['-m', 'unittest', 'discover', '-s', folder, '-q'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    HOME: home,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
  },
});
let failed: Error | undefined;
child.on('error', (e) => {
  failed = e;
});
child.on('close', (code, signal) => {
  if (failed) console.error(`could not start python3: ${failed.message}`);
  const left = fs.readdirSync(tmp);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  if (left.length > 0)
    console.error(
      `\n${folder}: the tests left ${String(left.length)} item(s) in their temp folder: ${left.slice(0, 10).join(', ')}\n` +
        `  remove each one the test makes (self.addCleanup(shutil.rmtree, d, True) or tempfile.TemporaryDirectory)`,
    );
  process.exit(left.length > 0 || signal !== null ? 1 : (code ?? 1));
});
