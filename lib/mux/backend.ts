import { execFile, execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Attachment, attach, MuxClient } from './client.ts';
import { REPLAY_HISTORY } from './core.ts';

export function termScrollback(mux: boolean): number {
  return mux ? REPLAY_HISTORY : 0;
}

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli.ts');

export interface Backend {
  run: (args: string[]) => Promise<string | null>;
  runIn: (args: string[], input: string) => Promise<string | null>;
  runSync: (args: string[]) => string | null;
  attach?: (
    target: string,
    size: { cols: number; rows: number },
    onData: (d: string) => void,
    onEnd: (err: string) => void,
  ) => Attachment;
}

export function tmuxBackend(tmuxArgs: string[], home: string = os.homedir()): Backend {
  return {
    run: (args) =>
      new Promise((resolve) => {
        execFile('tmux', [...tmuxArgs, ...args], { cwd: home, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
          resolve(err ? null : out);
        });
      }),
    runIn: (args, input) =>
      new Promise((resolve) => {
        const child = execFile('tmux', [...tmuxArgs, ...args], { cwd: home }, (err, out) => {
          resolve(err ? null : out);
        });
        child.stdin?.on('error', () => {});
        child.stdin?.end(input);
      }),
    runSync: (args) => {
      try {
        return execFileSync('tmux', [...tmuxArgs, ...args], { cwd: home, encoding: 'utf8' });
      } catch {
        return null;
      }
    },
  };
}

export function muxBackend(socket: string): Backend {
  const client = new MuxClient(socket);
  const run = async (args: string[], input = ''): Promise<string | null> => {
    const r = await client.run(args, input);
    return r.code === 0 ? r.out : null;
  };
  return {
    run: (args) => run(args),
    runIn: (args, input) => run(args, input),
    runSync: (args) => {
      try {
        return execFileSync(process.execPath, [CLI, '-u', '-L', socket, ...args], {
          encoding: 'utf8',
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
        });
      } catch {
        return null;
      }
    },
    attach: (target, size, onData, onEnd) => attach(socket, target, size, onData, onEnd),
  };
}

export function termMessage(
  msg: string,
  term: { write: (d: string) => void; resize: (c: number, r: number) => void },
): void {
  if (msg.startsWith('\u0000resize:')) {
    const [c, r] = msg.slice(8).split(',').map(Number);
    if (c !== undefined && r !== undefined && c > 0 && r > 0) term.resize(Math.min(c, 500), Math.min(r, 200));
    return;
  }
  term.write(msg);
}

export const REMOTE_KEYS = 'thoth-remote';
const ifMouse = (otherwise: string): string =>
  `if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" "send-keys -M" "${otherwise}"`;
export const REMOTE_MOUSE: readonly (readonly [string, string])[] = [
  ['WheelUpPane', ifMouse('copy-mode -e')],
  ['MouseDrag1Pane', ifMouse('copy-mode -M')],
  [
    'DoubleClick1Pane',
    ifMouse('copy-mode -H; send-keys -X select-word; run-shell -d 0.3; send-keys -X copy-pipe-and-cancel'),
  ],
  [
    'TripleClick1Pane',
    ifMouse('copy-mode -H; send-keys -X select-line; run-shell -d 0.3; send-keys -X copy-pipe-and-cancel'),
  ],
];

export function tmuxViewArgs(group: string, view: string, win: string, scoped: boolean): string[] {
  const set = (name: string, value: string): string[] => [';', 'set-option', '-t', view, name, value];
  const bind = REMOTE_MOUSE.flatMap(([key, cmd]) => [';', 'bind-key', '-T', REMOTE_KEYS, key, cmd]);
  return [
    'new-session',
    '-t',
    group,
    '-s',
    view,
    ...set('destroy-unattached', 'on'),
    ...set('status', 'off'),
    ...set('mouse', 'on'),
    ...set('history-limit', '50000'),
    ...(scoped ? [...set('prefix', 'None'), ...set('prefix2', 'None'), ...bind, ...set('key-table', REMOTE_KEYS)] : []),
    ';',
    'select-window',
    '-t',
    `${view}:${win}`,
    ...(scoped
      ? [
          ';',
          'set-hook',
          '-t',
          view,
          'session-window-changed',
          `if-shell -F '#{!=:#{window_id},${win}}' 'kill-session -t ${view}'`,
        ]
      : []),
  ];
}
