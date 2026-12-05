import fs from 'node:fs';
import path from 'node:path';

export const LOG = 'deploy.log';

export interface Result {
  at: Date;
  dir: string;
  app: boolean;
  problems: readonly string[];
  warnings: readonly string[];
}

const control = (c: string): boolean => {
  const n = c.charCodeAt(0);
  return n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029;
};
const shown = (l: string): string =>
  Array.from(l, (c) => (control(c) ? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}` : c)).join('');
const entryLines = (e: string): string[] => e.split('\n').map((l) => `  ${shown(l)}`);

export function text(r: Result): string {
  const result = r.problems.length > 0 ? 'DIFFERENT' : 'OK';
  const lines = [
    `${r.at.toISOString()} deploy ${r.dir}${r.app ? ' (server and app)' : ' (server)'}: ${result}`,
    ...r.problems.flatMap(entryLines),
    ...r.warnings.flatMap(entryLines),
  ];
  return `${lines.join('\n')}\n`;
}

export function save(file: string, entry: string): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, entry, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return true;
  } catch {
    return false;
  }
}
