import fs from 'node:fs';
import path from 'node:path';

export function keepAside(file: string, tag = 'replaced'): string | null {
  let data: Buffer;
  try {
    data = fs.readFileSync(file);
  } catch {
    return null;
  }
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.${tag}-`;
  try {
    for (const f of fs.readdirSync(dir))
      if (f.startsWith(prefix) && fs.readFileSync(path.join(dir, f)).equals(data)) return path.join(dir, f);
  } catch {}
  const copy = `${file}.${tag}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.writeFileSync(copy, data, { flag: 'wx', mode: 0o600 });
    return copy;
  } catch {
    return null;
  }
}
