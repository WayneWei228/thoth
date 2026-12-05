import fs from 'node:fs';
import path from 'node:path';

function helpers(root: string): string[] {
  const dir = path.join(root, 'node_modules', 'node-pty', 'prebuilds');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((p) => path.join(dir, p, 'spawn-helper'))
    .filter((f) => fs.existsSync(f));
}

if (process.platform !== 'win32')
  for (const f of helpers(process.argv[2] ?? path.join(import.meta.dirname, '..'))) fs.chmodSync(f, 0o755);
