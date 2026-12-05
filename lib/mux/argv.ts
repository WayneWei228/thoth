export interface Parsed {
  name: string;
  flags: Map<string, string>;
  multi: Map<string, string[]>;
  args: string[];
}

const VALUE_FLAGS: Record<string, string> = {
  'new-session': 'cFnstexy',
  'new-window': 'cFnte',
  'set-option': 't',
  'show-options': 't',
  'rename-window': 't',
  'kill-window': 't',
  'kill-session': 't',
  'kill-server': '',
  'has-session': 't',
  'list-windows': 'Ft',
  'list-panes': 'Ft',
  'list-sessions': 'F',
  'display-message': 'tc',
  'send-keys': 'tN',
  'load-buffer': 'b',
  'paste-buffer': 'bst',
  'delete-buffer': 'b',
  'capture-pane': 'bESt',
  'set-environment': 't',
  'select-window': 't',
  'resize-window': 'txy',
  'attach-session': 'tc',
};

const ALIASES: Record<string, string> = {
  new: 'new-session',
  neww: 'new-window',
  set: 'set-option',
  show: 'show-options',
  renamew: 'rename-window',
  killw: 'kill-window',
  'kill-ses': 'kill-session',
  has: 'has-session',
  lsw: 'list-windows',
  lsp: 'list-panes',
  ls: 'list-sessions',
  display: 'display-message',
  send: 'send-keys',
  loadb: 'load-buffer',
  pasteb: 'paste-buffer',
  deleteb: 'delete-buffer',
  capturep: 'capture-pane',
  setenv: 'set-environment',
  selectw: 'select-window',
  resizew: 'resize-window',
  attach: 'attach-session',
  a: 'attach-session',
  at: 'attach-session',
};

export function splitList(argv: string[]): string[][] {
  const out: string[][] = [[]];
  for (const a of argv) {
    if (a === ';') out.push([]);
    else out.at(-1)?.push(a === String.raw`\;` ? ';' : a);
  }
  return out.filter((c) => c.length > 0);
}

export function parse(words: string[]): Parsed {
  const [first = '', ...rest] = words;
  const name = ALIASES[first] ?? first;
  const valued = VALUE_FLAGS[name];
  if (valued === undefined) throw new Error(`unknown command: ${first}`);
  const flags = new Map<string, string>();
  const multi = new Map<string, string[]>();
  const set = (f: string, v: string): void => {
    flags.set(f, v);
    multi.set(f, [...(multi.get(f) ?? []), v]);
  };
  let i = 0;
  for (; i < rest.length; i++) {
    const w = rest[i] ?? '';
    if (w === '--') {
      i++;
      break;
    }
    if (!w.startsWith('-') || w === '-') break;
    for (let k = 1; k < w.length; k++) {
      const f = w.charAt(k);
      if (valued.includes(f)) {
        const inline = w.slice(k + 1);
        if (inline) set(f, inline);
        else {
          i++;
          const v = rest[i];
          if (v === undefined) throw new Error(`${name}: -${f} needs a value`);
          set(f, v);
        }
        break;
      }
      set(f, '');
    }
  }
  return { name, flags, multi, args: rest.slice(i) };
}

export function globalArgs(argv: string[]): { socket: string; version: boolean; rest: string[] } {
  let socket = 'default';
  let version = false;
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (a === '-u' || a === '-2') continue;
    if (a === '-V') version = true;
    else if (a === '-L') {
      const v = argv[i + 1];
      if (v === undefined) throw new Error('-L needs a socket name');
      socket = v;
      i++;
    } else if (a.startsWith('-L') && a.length > 2) socket = a.slice(2);
    else if (a === '-S' || a.startsWith('-S')) throw new Error('-S is not supported by thoth-mux: use -L');
    else break;
  }
  if (!/^[\w.-]+$/.test(socket)) throw new Error(`bad socket name: ${socket}`);
  return { socket, version, rest: argv.slice(i) };
}
