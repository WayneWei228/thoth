import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export interface RawCommand {
  name?: unknown;
  description?: unknown;
  argumentHint?: unknown;
}

export interface Command {
  name: string;
  description: string;
  hint: string;
  folders?: string[];
}

const HIDDEN = /^(__|workflow-launch-exec$|heapdump$)/;
const NAME = /^[A-Za-z0-9][\w:.-]*$/;

const oneLine = (v: unknown): string => (typeof v === 'string' ? v.replaceAll(/\s+/g, ' ').trim() : '');

export function clean(list: unknown): Command[] {
  const seen = new Set<string>();
  const out: Command[] = [];
  for (const c of Array.isArray(list) ? (list as unknown[]) : []) {
    if (c === null || typeof c !== 'object') continue;
    const raw = c as RawCommand;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!NAME.test(name) || HIDDEN.test(name) || seen.has(name)) continue;
    seen.add(name);
    const description = oneLine(raw.description);
    out.push({
      name,
      description: description.length > 200 ? `${description.slice(0, 199)}…` : description,
      hint: oneLine(raw.argumentHint).slice(0, 80),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function merge(base: Command[], perFolder: Record<string, Command[]>): Command[] {
  const out = new Map<string, Command>(base.map((c) => [c.name, { ...c }]));
  for (const [folder, list] of Object.entries(perFolder)) {
    for (const c of list) {
      const have = out.get(c.name);
      if (!have) out.set(c.name, { ...c, folders: [folder] });
      else if (have.folders && !have.folders.includes(folder)) have.folders.push(folder);
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function parse(text: unknown): { name: string; args: string } | null {
  const m = /^\/([A-Za-z0-9][\w:.-]*)(?:\s+([\s\S]*))?$/.exec(typeof text === 'string' ? text.trim() : '');
  if (!m) return null;
  return { name: m[1] ?? '', args: (m[2] ?? '').trim() };
}

export function typed(text: unknown): string | null {
  const c = parse(text);
  if (!c) return null;
  return c.args ? `/${c.name} ${c.args.replaceAll(/[\r\n]+/g, ' ')}` : `/${c.name} `;
}

export function commandAgent(
  asked: string,
  providers: readonly { id: string; name: string; can: { commands: boolean } }[],
): string {
  const withCommands = providers.filter((p) => p.can.commands);
  if (asked === '') return withCommands[0]?.id ?? providers[0]?.id ?? '';
  const p = providers.find((x) => x.id === asked);
  if (!p) throw new Error('Unknown agent');
  if (!p.can.commands) throw new Error(`${p.name} has no slash commands`);
  return p.id;
}

export function menuAfterEnter(seen: { command: boolean; pressed: boolean; echoed: boolean }): 'sent' | 'menu' {
  return seen.command && seen.pressed && seen.echoed ? 'sent' : 'menu';
}

function listIn(line: string): { commands?: unknown[]; other?: true } | undefined {
  let j: unknown;
  try {
    j = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (j === null || typeof j !== 'object' || (j as { type?: unknown }).type !== 'control_response') return undefined;
  const response = (j as { response?: { response?: unknown } }).response;
  const r = (response?.response ?? response ?? {}) as { commands?: unknown };
  return Array.isArray(r.commands) ? { commands: r.commands as unknown[] } : { other: true };
}

export function ask(cwd: string, { timeout = 8000, bin = 'claude' } = {}): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    let p: ChildProcessWithoutNullStreams;
    try {
      p = spawn(
        bin,
        [
          '-p',
          '--input-format',
          'stream-json',
          '--output-format',
          'stream-json',
          '--verbose',
          '--no-session-persistence',
        ],
        { cwd, stdio: 'pipe' },
      );
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    let buf = '';
    let over = false;
    const end = (err: Error | null, list?: unknown[]): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      p.kill('SIGKILL');
      if (err) reject(err);
      else resolve(list ?? []);
    };
    const timer = setTimeout(() => {
      end(new Error('Claude Code did not list its commands in time'));
    }, timeout);
    p.on('error', (e) => {
      end(e);
    });
    p.on('exit', () => {
      end(new Error('Claude Code ended before it listed its commands'));
    });
    p.stdin.on('error', () => {});
    p.stderr.resume();
    p.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) {
        const found = listIn(l);
        if (!found) continue;
        if (found.commands) end(null, found.commands);
        else end(new Error('Claude Code gave no command list'));
        return;
      }
    });
    p.stdin.write(
      `${JSON.stringify({ type: 'control_request', request_id: 'commands', request: { subtype: 'initialize' } })}\n`,
    );
  });
}

interface Entry {
  at: number;
  list?: Command[];
  pending?: Promise<Command[]> | null;
  failed?: { at: number; error: unknown };
}

export function cache({
  ttl = 60_000,
  failTtl = 30_000,
  askFn = (folder: string): Promise<unknown> => ask(folder),
}: { ttl?: number; failTtl?: number; askFn?: (folder: string) => Promise<unknown> } = {}): {
  forFolder: (folder: string) => Promise<Command[]>;
  list: (base: string, folders: string[]) => Promise<Command[]>;
} {
  const lists = new Map<string, Entry>();
  function forFolder(folder: string): Promise<Command[]> {
    const e = lists.get(folder) ?? { at: 0 };
    if (e.list && Date.now() - e.at < ttl) return Promise.resolve(e.list);
    if (!e.pending && !e.list && e.failed && Date.now() - e.failed.at < failTtl)
      return Promise.reject(e.failed.error instanceof Error ? e.failed.error : new Error(String(e.failed.error)));
    if (!e.pending) {
      e.pending = askFn(folder)
        .then((raw) => {
          e.list = clean(raw);
          e.at = Date.now();
          delete e.failed;
          return e.list;
        })
        .catch((error: unknown) => {
          e.failed = { at: Date.now(), error };
          if (e.list) return e.list;
          throw error;
        })
        .finally(() => {
          e.pending = null;
        });
      lists.set(folder, e);
    }
    return e.pending;
  }
  async function list(base: string, folders: string[]): Promise<Command[]> {
    const others = [...new Set(folders)].filter((f) => f !== '' && f !== base);
    const [baseList, ...rest] = await Promise.all([
      forFolder(base),
      ...others.map((f) => forFolder(f).catch((): Command[] => [])),
    ]);
    return merge(baseList, Object.fromEntries(others.map((f, i) => [f, rest[i] ?? []])));
  }
  return { forFolder, list };
}

export type CommandCache = ReturnType<typeof cache>;

const within = <T>(p: Promise<T>, ms: number, late: T): Promise<T> =>
  ms <= 0
    ? p
    : Promise.race([
        p,
        new Promise<T>((resolve) => {
          setTimeout(() => {
            resolve(late);
          }, ms);
        }),
      ]);

export async function listFor(
  caches: ReadonlyMap<string, CommandCache>,
  choice: string,
  {
    fallback,
    base,
    sessions,
    grace = 2500,
  }: { fallback: string; base: string; sessions: readonly { agent: string; folder: string }[]; grace?: number },
): Promise<(Command & { agent?: string })[]> {
  const listOf = (id: string, c: CommandCache): Promise<Command[]> =>
    c.list(
      base,
      sessions.filter((s) => s.agent === id).map((s) => s.folder),
    );
  if (choice !== 'all') {
    const id = choice === '' ? fallback : choice;
    const c = caches.get(id);
    if (!c) throw new Error(`No slash commands for ${id}`);
    return listOf(id, c);
  }
  const all = [...caches.entries()];
  const got = await Promise.allSettled(
    all.map(([id, c]) => (id === fallback ? listOf(id, c) : within(listOf(id, c), grace, []))),
  );
  const failed = got.find((g) => g.status === 'rejected');
  if (failed && got.every((g) => g.status === 'rejected')) throw failed.reason;
  return got.flatMap((g, i) =>
    g.status === 'fulfilled' ? g.value.map((c) => ({ ...c, agent: all[i]?.[0] ?? '' })) : [],
  );
}
