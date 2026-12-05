import fs from 'node:fs';
import path from 'node:path';

import { snapshot, type RawWindow } from './probe.ts';
import { readingOf, type ProbeReading } from './quota.ts';

export interface StatusLine {
  type: 'command';
  command: string;
  padding?: number;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const shq = (s: string): string => `'${s.replaceAll("'", String.raw`'\''`)}'`;

function lineIn(file: string): StatusLine | null {
  try {
    const s = obj(JSON.parse(fs.readFileSync(file, 'utf8')));
    const line = obj(s?.['statusLine']);
    const command = line?.['command'];
    if (line?.['type'] !== 'command' || typeof command !== 'string' || command.trim() === '') return null;
    const padding = line['padding'];
    return typeof padding === 'number' && Number.isFinite(padding)
      ? { type: 'command', command, padding }
      : { type: 'command', command };
  } catch {
    return null;
  }
}

export function projectStatusLine(folder: string, trusted: (folder: string) => boolean): StatusLine | null {
  if (!folder || !trusted(folder)) return null;
  return (
    lineIn(path.join(folder, '.claude', 'settings.local.json')) ?? lineIn(path.join(folder, '.claude', 'settings.json'))
  );
}

export function userStatusLine(home: string, env: NodeJS.ProcessEnv): StatusLine | null {
  return lineIn(path.join((env['CLAUDE_CONFIG_DIR'] ?? '') || path.join(home, '.claude'), 'settings.json'));
}

export function statusLine(port: number, own: StatusLine | null): StatusLine {
  const p = String(Math.trunc(port));
  const send =
    `printf '%s' "$input" | curl -s -m 1 -o /dev/null -X POST -H 'Content-Type: application/json' ` +
    `-H "X-Pane: $TMUX_PANE" --data-binary @- 'http://127.0.0.1:${p}/api/hook?event=StatusLine' >/dev/null 2>&1 &`;
  const chain = own ? ` printf '%s' "$input" | sh -c ${shq(own.command)}` : '';
  const line: StatusLine = { type: 'command', command: `input=$(cat; echo .); input=\${input%.}; ${send}${chain}` };
  if (own?.padding !== undefined) line.padding = own.padding;
  return line;
}

export function claudeStatusQuota(input: unknown, nowMs: number): ProbeReading | null {
  const limits = obj(obj(input)?.['rate_limits']);
  if (!limits) return null;
  const windows: RawWindow[] = [];
  for (const [name, v] of Object.entries(limits)) {
    const w = obj(v);
    if (!w) continue;
    const used = w['used_percentage'];
    const left = typeof used === 'number' && Number.isFinite(used) && used >= 0 ? 100 - Math.min(used, 100) : null;
    if (name === 'five_hour' || name === 'seven_day')
      windows.push({ name, remaining_percent: left, resets_at: w['resets_at'] });
    else if (/^seven_day_[a-z\d_]{1,32}$/.test(name))
      windows.push({
        name,
        remaining_percent: left,
        resets_at: w['resets_at'],
        scope: name.slice('seven_day_'.length),
      });
  }
  const s = snapshot(windows, nowMs);
  return s.status === 'unknown' ? null : readingOf(s);
}
