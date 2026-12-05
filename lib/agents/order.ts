import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { isAgent, providers } from './index.ts';

export const defaultOrder = (): string[] => providers().map((p) => p.id);

export function normalOrder(ids: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const id of ids) if (isAgent(id) && !out.includes(id)) out.push(id);
  for (const id of defaultOrder()) if (!out.includes(id)) out.push(id);
  return out;
}

export function readOrder(file: string): string[] {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    const order = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)['order'] : undefined;
    return Array.isArray(order) ? normalOrder(order as unknown[]) : defaultOrder();
  } catch {
    return defaultOrder();
  }
}

export function writeOrder(file: string, ids: readonly unknown[]): string[] {
  const order = normalOrder(ids);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify({ order }, null, 2)}\n`);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return order;
}

export function orderAction(id: string): { agent: string; dir: 'up' | 'down' } | null {
  const m = /^agent\.(up|down)\.([a-z][\da-z_-]{0,23})$/.exec(id);
  if (!m || !isAgent(m[2])) return null;
  return { agent: m[2], dir: m[1] === 'up' ? 'up' : 'down' };
}

export function moved(order: readonly string[], id: string, dir: 'up' | 'down'): string[] {
  const out = [...order];
  const i = out.indexOf(id);
  const j = dir === 'up' ? i - 1 : i + 1;
  if (i === -1 || j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j] as string, id];
  return out;
}
