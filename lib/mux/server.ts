import net from 'node:net';

import { connectTo, NoServer, ServerBusy } from './connect.ts';
import type { Mux } from './core.ts';
import {
  nonce as newNonce,
  num,
  proof,
  readLines,
  removeSecret,
  sameProof,
  send,
  serverEndpoint,
  startLock,
  str,
  strings,
  takeLock,
} from './protocol.ts';

const AUTH_MS = 3000;
const WINDOWS_CHECK_MS = 5000;

export interface MuxServer {
  close: () => Promise<void>;
}

export async function serve(
  mux: Mux,
  name: string,
  afterRun: () => void = () => {},
  opts: { checkMs?: number } = {},
): Promise<MuxServer> {
  const unlock = takeLock(startLock(name));
  let token: string;
  let sock: string;
  const conns = new Set<net.Socket>();
  const state = { closing: false };
  const server = net.createServer((c) => {
    conns.add(c);
    c.on('close', () => conns.delete(c));
    handle(mux, c, token, afterRun, state);
  });
  try {
    const live = await connectTo(
      name,
      opts.checkMs ?? (process.platform === 'win32' ? WINDOWS_CHECK_MS : undefined),
    ).then(
      (c) => {
        c.sock.destroy();
        return true;
      },
      (e: unknown) => {
        if (e instanceof NoServer) return false;
        if (e instanceof ServerBusy && process.platform === 'win32') return false;
        throw e;
      },
    );
    if (live) throw new Error(`a thoth-mux server named ${name} already runs`);
    const ep = serverEndpoint(name);
    token = ep.token;
    sock = ep.path;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(sock, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } finally {
    unlock();
  }
  return {
    close: async () => {
      state.closing = true;
      server.close();
      removeSecret(name, token);
      await Promise.all(
        [...conns].map(
          (c) =>
            new Promise<void>((resolve) => {
              c.once('close', () => {
                resolve();
              });
              c.end();
            }),
        ),
      );
    },
  };
}

function handle(mux: Mux, c: net.Socket, token: string, afterRun: () => void, state: { closing: boolean }): void {
  c.on('error', () => {});
  let attached = false;
  let stop: () => void = () => {};
  let pane: ReturnType<Mux['paneOf']> | null = null;
  const mine = newNonce();
  let authed = false;
  const timer = setTimeout(() => {
    if (!authed) c.destroy();
  }, AUTH_MS);
  c.on('close', () => {
    clearTimeout(timer);
    stop();
  });
  readLines(c, (m) => {
    if (!authed) {
      if (m['op'] === 'hello') send(c, { t: 'hello', proof: proof(token, 'server', str(m['nonce'])), nonce: mine });
      else if (m['op'] === 'auth' && sameProof(str(m['proof']), proof(token, 'client', mine))) {
        authed = true;
        clearTimeout(timer);
      } else c.destroy();
      return;
    }
    if (attached) {
      if (m['t'] === 'input') pane?.write(str(m['d']));
      else if (m['t'] === 'resize') pane?.resize(num(m['cols'], 80), num(m['rows'], 24));
      return;
    }
    if (m['op'] === 'run' && state.closing) {
      send(c, { id: m['id'], code: 1, out: '', err: 'server exited', retry: true });
    } else if (m['op'] === 'run') {
      void mux.run(strings(m['argv']), str(m['stdin']), str(m['cwd']) || undefined).then((r) => {
        send(c, { id: m['id'], ...r });
        afterRun();
      });
    } else if (m['op'] === 'attach') {
      attached = true;
      try {
        pane = mux.paneOf(str(m['target']));
      } catch (e) {
        send(c, { t: 'error', err: e instanceof Error ? e.message : String(e) });
        c.end();
        return;
      }
      const p = pane;
      p.resize(num(m['cols'], 80), num(m['rows'], 24));
      send(c, { t: 'data', d: p.replay() });
      stop = p.watch({
        data: (d) => {
          send(c, { t: 'data', d });
        },
        end: () => {
          send(c, { t: 'end' });
          c.end();
        },
      });
    }
  });
}
