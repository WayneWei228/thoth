import fs from 'node:fs';

interface LockEntry {
  version?: unknown;
  integrity?: unknown;
  dev?: unknown;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function prodPackages(text: string): string[] {
  const lock = JSON.parse(text) as { packages?: Record<string, LockEntry> };
  return Object.entries(lock.packages ?? {})
    .filter(([p, e]) => p !== '' && e.dev !== true)
    .map(([p, e]) => `${p}@${str(e.version)} ${str(e.integrity)}`)
    .sort();
}

if ((import.meta.main as boolean | undefined) !== false) {
  const [a, b] = process.argv.slice(2);
  let same = false;
  try {
    if (a !== undefined && b !== undefined)
      same =
        prodPackages(fs.readFileSync(a, 'utf8')).join('\n') === prodPackages(fs.readFileSync(b, 'utf8')).join('\n');
  } catch {
    same = false;
  }
  process.exitCode = same ? 0 : 1;
}
