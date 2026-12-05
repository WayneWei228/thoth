import * as Argv from './argv.ts';
import { attach, MuxClient } from './client.ts';

const PREFIX = '\u0002';

export function detachKeys(
  input: string,
  afterPrefix: boolean,
): { send: string; detach: boolean; afterPrefix: boolean } {
  let send = '';
  let prefix = afterPrefix;
  for (const ch of input) {
    if (prefix) {
      prefix = false;
      if (ch === 'd') return { send, detach: true, afterPrefix: false };
      send += ch === PREFIX ? PREFIX : PREFIX + ch;
    } else if (ch === PREFIX) prefix = true;
    else send += ch;
  }
  return { send, detach: false, afterPrefix: prefix };
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d: string) => {
      data += d;
    });
    process.stdin.on('end', () => {
      resolve(data);
    });
  });
}

function attachHere(socket: string, target: string): void {
  const out = process.stdout;
  const size = (): { cols: number; rows: number } => ({ cols: out.columns || 80, rows: out.rows || 24 });
  let afterPrefix = false;
  const restore = (): void => {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
  };
  const a = attach(
    socket,
    target,
    size(),
    (d) => out.write(d),
    (err) => {
      restore();
      out.write('\u001B[0m\u001B[?25h\r\n');
      if (err) process.stderr.write(`${err}\n`);
      out.write(err ? '' : '[detached]\n');
      process.exit(err ? 1 : 0);
    },
  );
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d: string) => {
    const k = detachKeys(d, afterPrefix);
    afterPrefix = k.afterPrefix;
    if (k.send) a.write(k.send);
    if (k.detach) a.close();
  });
  out.on('resize', () => {
    const s = size();
    a.resize(s.cols, s.rows);
  });
}

async function main(argv: string[]): Promise<number> {
  let g: ReturnType<typeof Argv.globalArgs>;
  try {
    g = Argv.globalArgs(argv);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
  if (g.version) {
    process.stdout.write('thoth-mux 1\n');
    return 0;
  }
  const list = Argv.splitList(g.rest);
  const first = list[0];
  if (list.length === 1 && first) {
    let c: Argv.Parsed | null = null;
    try {
      c = Argv.parse(first);
    } catch {}
    if (c?.name === 'attach-session') {
      attachHere(g.socket, c.flags.get('t') ?? '');
      return -1;
    }
  }
  const needsStdin = list.some((w) => {
    try {
      const c = Argv.parse(w);
      return c.name === 'load-buffer' && c.args[0] === '-';
    } catch {
      return false;
    }
  });
  const stdin = needsStdin ? await readStdin() : '';
  const client = new MuxClient(g.socket);
  const r = await client.run(g.rest, stdin);
  client.close();
  process.stdout.write(r.out);
  if (r.err) process.stderr.write(`${r.err}\n`);
  return r.code;
}

if (import.meta.main) {
  const code = await main(process.argv.slice(2));
  if (code >= 0) process.exitCode = code;
}
