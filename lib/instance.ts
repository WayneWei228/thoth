import os from 'node:os';
import path from 'node:path';

export interface Instance {
  port: number;
  home: string;
  socket: string;
  test: string;
  tmuxArgs: string[];
  mux: boolean;
  muxSocket: string;
}

export function instance(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Instance {
  const socket = (env['CC_PANEL_TMUX_SOCKET'] ?? '').trim();
  if (socket && !/^[\w.-]+$/.test(socket)) throw new Error(`bad CC_PANEL_TMUX_SOCKET: ${socket}`);
  return {
    port: Number((env['CC_PANEL_PORT'] ?? '') || 7878),
    home: (env['CC_PANEL_HOME'] ?? '') || path.join(os.homedir(), '.config', 'cc-panel'),
    socket,
    test: (env['CC_PANEL_INSTANCE'] ?? '').trim(),
    tmuxArgs: socket ? ['-u', '-L', socket] : ['-u'],
    mux: platform === 'win32' || env['CC_PANEL_MUX'] === '1',
    muxSocket: socket || 'default',
  };
}

const GUARDED = ['Desktop', 'Documents', 'Downloads', path.join('Library', 'Mobile Documents')];
export function guardedFolder(p: string | null | undefined, home: string = os.homedir()): boolean {
  const abs = path.resolve(p ?? '');
  return GUARDED.some((g) => {
    const root = path.join(home, g);
    return abs === root || abs.startsWith(root + path.sep);
  });
}
