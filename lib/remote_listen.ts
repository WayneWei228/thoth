import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Duplex } from 'node:stream';

export interface ListenPlanEntry {
  ip: string;
  plain: boolean;
}

export interface RemoteListenerOptions {
  handler: http.RequestListener;
  upgrade: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
  log?: (msg: string) => void;
  idleMs?: number;
}

export interface RemoteListeners {
  setCert: (pair: { key: string | Buffer; cert: string }) => void;
  sync: (plan: ListenPlanEntry[], port: number) => Promise<unknown[]>;
  closeAll: () => void;
  dropConnections: () => number;
  connect: (stream: Duplex) => boolean;
  addresses: () => string[];
}

export function createRemoteListeners({
  handler,
  upgrade,
  log = () => {},
  idleMs = 10_000,
}: RemoteListenerOptions): RemoteListeners {
  const servers = new Map<string, { srv: net.Server; plain: boolean }>();
  const open = new Set<Duplex>();
  let tlsServer: https.Server | null = null,
    certPem = '';
  const plainServer = http.createServer(handler);
  plainServer.on('upgrade', upgrade);

  function setCert({ key, cert }: { key: string | Buffer; cert: string }): void {
    if (cert === certPem) return;
    certPem = cert;
    if (tlsServer) {
      tlsServer.setSecureContext({ key, cert, minVersion: 'TLSv1.2' });
    } else {
      tlsServer = https.createServer({ key, cert, minVersion: 'TLSv1.2' }, handler);
      tlsServer.on('upgrade', upgrade);
      tlsServer.on('tlsClientError', (_e, s) => {
        try {
          s.destroy();
        } catch {}
      });
    }
  }

  function onSocket(sock: net.Socket, plain: boolean): void {
    open.add(sock);
    sock.on('close', () => open.delete(sock));
    sock.on('error', () => {});
    sock.setTimeout(idleMs, () => sock.destroy());
    sock.once('data', (b: Buffer) => {
      sock.setTimeout(0);
      sock.pause();
      sock.unshift(b);
      if (b[0] === 0x16 && tlsServer) tlsServer.emit('connection', sock);
      else if (plain) plainServer.emit('connection', sock);
      else {
        sock.destroy();
        return;
      }
      process.nextTick(() => sock.resume());
    });
  }

  function sync(plan: ListenPlanEntry[], port: number): Promise<unknown[]> {
    const started: Promise<void>[] = [];
    const want = new Map(plan.map((p) => [p.ip, p]));
    for (const [ip, s] of servers) {
      if (want.get(ip)?.plain !== s.plain) {
        s.srv.close();
        servers.delete(ip);
      }
    }
    for (const { ip, plain } of plan) {
      if (servers.has(ip)) continue;
      const srv = net.createServer((sock) => {
        onSocket(sock, plain);
      });
      started.push(
        new Promise((resolve) => {
          srv.on('error', (e) => {
            log(`remote ${ip}:${String(port)}: ${e.message}`);
            if (servers.get(ip)?.srv === srv) servers.delete(ip);
            resolve();
          });
          srv.listen(port, ip, () => {
            log(
              `remote access on ${ip.includes(':') ? `[${ip}]` : ip}:${String(port)} (${plain ? 'TLS or Tailscale HTTP' : 'TLS only'}, token required)`,
            );
            resolve();
          });
        }),
      );
      servers.set(ip, { srv, plain });
    }
    return Promise.all(started);
  }

  function closeAll(): void {
    for (const [ip, s] of servers) {
      s.srv.close();
      servers.delete(ip);
    }
    dropConnections();
  }

  function dropConnections(): number {
    const n = open.size;
    for (const sock of open) sock.destroy();
    open.clear();
    return n;
  }

  function connect(stream: Duplex): boolean {
    if (!tlsServer) {
      stream.destroy();
      return false;
    }
    open.add(stream);
    stream.on('close', () => open.delete(stream));
    tlsServer.emit('connection', stream);
    return true;
  }

  return { setCert, sync, closeAll, dropConnections, connect, addresses: () => [...servers.keys()] };
}
