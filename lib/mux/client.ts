import { spawn } from 'node:child_process';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Argv from './argv.ts';
import type { Result } from './core.ts';
import { type Conn, connectTo, label, NoServer, ServerBusy } from './connect.ts';
import { num, send, str } from './protocol.ts';

const DAEMON = path.join(path.dirname(fileURLToPath(import.meta.url)), 'daemon.ts');
const START_MS = process.platform === 'win32' ? 8000 : 3000;
const POLL_MS = 25;
const ANSWER_MS = 10_000;

export function startsSession(argv: string[]): boolean {
  return Argv.splitList(argv).some((words) => {
    try {
      return Argv.parse(words).name === 'new-session';
    } catch {
      return false;
    }
  });
}

export function daemonEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  delete out['TMUX'];
  delete out['TMUX_PANE'];
  delete out['ORIGINAL_PATH'];
  return out;
}

async function startDaemon(name: string): Promise<Conn> {
  const child = spawn(process.execPath, [DAEMON, '-L', name], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    cwd: os.homedir(),
    env: daemonEnv(process.env),
  });
  child.unref();
  const deadline = Date.now() + START_MS;
  for (;;) {
    try {
      return await connectTo(name);
    } catch (e) {
      if (!(e instanceof NoServer) && !(e instanceof ServerBusy)) throw e;
      if (Date.now() > deadline) throw new Error(`thoth-mux server did not start on ${label(name)}`, { cause: e });
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }
}

type Done = (r: Result, retry: boolean) => void;

export function startsDaemon(e: unknown, platform: NodeJS.Platform): boolean {
  return e instanceof NoServer || (e instanceof ServerBusy && platform === 'win32');
}

export class MuxClient {
  private conn: Promise<Conn> | null = null;
  private nextId = 1;
  private readonly waiting = new Map<number, { done: Done; sock: net.Socket }>();
  private readonly dropped = new WeakSet<net.Socket>();
  readonly socket: string;
  private readonly answerMs: number;

  private readonly handshakeMs: number | undefined;

  constructor(socket = 'default', answerMs = ANSWER_MS, handshakeMs?: number) {
    this.socket = socket;
    this.answerMs = answerMs;
    this.handshakeMs = handshakeMs;
  }

  async run(argv: string[], stdin = '', cwd = process.cwd()): Promise<Result> {
    const first = await this.once(argv, stdin, cwd);
    if (!first.retry) return first.result;
    const again = await this.once(argv, stdin, cwd);
    return again.result;
  }

  close(): void {
    this.drop();
  }

  private async once(argv: string[], stdin: string, cwd: string): Promise<{ result: Result; retry: boolean }> {
    let c: Conn;
    try {
      c = await this.connection(startsSession(argv));
    } catch (e) {
      return { result: { code: 1, out: '', err: e instanceof Error ? e.message : String(e) }, retry: false };
    }
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        setImmediate(() => {
          if (!this.waiting.has(id)) return;
          this.waiting.delete(id);
          resolve({ result: { code: 1, out: '', err: 'thoth-mux server did not answer' }, retry: false });
          this.drop();
        });
      }, this.answerMs);
      const done: Done = (result, retry) => {
        clearTimeout(timer);
        resolve({ result, retry });
      };
      this.waiting.set(id, { done, sock: c.sock });
      send(c.sock, { id, op: 'run', argv, stdin, cwd });
    });
  }

  private drop(): void {
    const dead = this.conn;
    this.conn = null;
    void dead
      ?.then((c) => {
        this.dropped.add(c.sock);
        c.sock.destroy();
      })
      .catch(() => {});
  }

  private connection(start: boolean): Promise<Conn> {
    if (this.conn) return this.conn;
    const made = connectTo(this.socket, this.handshakeMs).catch((e: unknown) => {
      if (!start || !startsDaemon(e, process.platform)) throw e;
      return startDaemon(this.socket);
    });
    this.conn = made;
    made.then(
      (c) => {
        let retiring = false;
        c.onMessage = (m) => {
          const id = num(m['id'], 0);
          const open = this.waiting.get(id);
          if (open?.sock !== c.sock) return;
          this.waiting.delete(id);
          const retry = m['retry'] === true;
          if (retry && this.conn === made) this.conn = null;
          if (retry) retiring = true;
          open.done({ code: num(m['code'], 1), out: str(m['out']), err: str(m['err']) }, retry);
          if (retiring && ![...this.waiting.values()].some((w) => w.sock === c.sock)) c.sock.end();
        };
        c.sock.on('close', () => {
          if (this.conn === made) this.conn = null;
          const again = !this.dropped.has(c.sock);
          const open = [...this.waiting].filter(([, w]) => w.sock === c.sock);
          for (const [id] of open) this.waiting.delete(id);
          for (const [, { done }] of open)
            done({ code: 1, out: '', err: again ? 'server exited' : 'connection closed' }, again);
        });
      },
      () => {
        if (this.conn === made) this.conn = null;
      },
    );
    return made;
  }
}

export interface Attachment {
  write: (d: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
}

export function attach(
  socket: string,
  target: string,
  size: { cols: number; rows: number },
  onData: (d: string) => void,
  onEnd: (err: string) => void,
): Attachment {
  let ended = false;
  const end = (err: string): void => {
    if (ended) return;
    ended = true;
    onEnd(err);
  };
  let conn: Conn | null = null;
  let closed = false;
  const early: Record<string, unknown>[] = [];
  const out = (m: Record<string, unknown>): void => {
    if (conn) send(conn.sock, m);
    else early.push(m);
  };
  connectTo(socket).then(
    (c) => {
      conn = c;
      if (closed) {
        c.sock.end();
        end('');
        return;
      }
      let answered = false;
      c.sock.on('error', (e) => {
        end(answered ? `connection lost: ${e.message}` : 'server exited');
      });
      c.sock.on('close', () => {
        end(answered ? '' : 'server exited');
      });
      c.onMessage = (m) => {
        answered = true;
        if (m['t'] === 'data') onData(str(m['d']));
        else if (m['t'] === 'error') end(str(m['err']));
        else if (m['t'] === 'end') end('');
      };
      send(c.sock, { op: 'attach', target, cols: size.cols, rows: size.rows });
      for (const m of early.splice(0)) send(c.sock, m);
    },
    (e: unknown) => {
      end(e instanceof Error ? e.message : String(e));
    },
  );
  return {
    write: (d) => {
      out({ t: 'input', d });
    },
    resize: (cols, rows) => {
      out({ t: 'resize', cols, rows });
    },
    close: () => {
      closed = true;
      conn?.sock.end();
    },
  };
}
