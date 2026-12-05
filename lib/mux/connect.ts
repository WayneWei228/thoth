import net from 'node:net';

import { clientEndpoint, nonce as newNonce, proof, readLines, sameProof, send, socketPath, str } from './protocol.ts';

const HANDSHAKE_MS = 1000;

export class NoServer extends Error {}

export class ServerBusy extends Error {}

export const label = (name: string): string =>
  process.platform === 'win32' ? `thoth-mux server ${name}` : socketPath(name);

export interface Conn {
  sock: net.Socket;
  onMessage: (m: Record<string, unknown>) => void;
}

export function connectTo(
  name: string,
  handshakeMs = HANDSHAKE_MS,
  dial: (path: string) => net.Socket = (p) => net.connect(p),
): Promise<Conn> {
  let ep: ReturnType<typeof clientEndpoint>;
  try {
    ep = clientEndpoint(name);
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)));
  }
  if (ep === null) return Promise.reject(new NoServer(`no server running on ${label(name)}`));
  const mine = newNonce();
  return new Promise<Conn>((resolve, reject) => {
    let settled = false;
    const sock = dial(ep.path);
    const conn: Conn = { sock, onMessage: () => {} };
    const end = (e: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.off('close', onClose);
      if (e) {
        sock.destroy();
        reject(e);
      } else resolve(conn);
    };
    const timer = setTimeout(() => {
      end(new ServerBusy(`thoth-mux server ${name} is busy: it did not answer within ${String(handshakeMs)} ms`));
    }, handshakeMs);
    let connected = false;
    const onClose = (): void => {
      end(new NoServer(`no server running on ${label(name)}${connected ? ': closed' : ''}`));
    };
    sock.on('error', () => {});
    sock.once('close', onClose);
    sock.once('connect', () => {
      connected = true;
      readLines(sock, (m) => {
        conn.onMessage(m);
      });
      conn.onMessage = (m) => {
        if (m['t'] !== 'hello' || !sameProof(str(m['proof']), proof(ep.token, 'server', mine))) {
          end(new NoServer(`no server running on ${label(name)}: it did not prove it is this user’s`));
          return;
        }
        conn.onMessage = () => {};
        send(sock, { op: 'auth', proof: proof(ep.token, 'client', str(m['nonce'])) });
        end(null);
      };
      send(sock, { op: 'hello', nonce: mine });
    });
  });
}
