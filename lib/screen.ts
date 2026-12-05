const ESC = String.fromCodePoint(27);
export const ANSI = new RegExp(String.raw`${ESC}\[[\d;?]*[A-Za-z]`, 'g');

export interface MenuOption {
  n: number;
  label: string;
  description?: string;
  checked?: boolean;
}

export interface ScreenState {
  state: 'needs' | 'working' | 'idle' | 'starting';
  last: string;
  options: MenuOption[];
  selected: number;
  question: string;
  live: string;
  background: boolean;
  multi: boolean;
  onSubmit: boolean;
}

const at0 = (lines: readonly string[], i: number): string => lines[i] ?? '';
const joinWrapped = (x: string, y: string): string =>
  /\P{ASCII}$/u.test(x) || /^\P{ASCII}/u.test(y) ? x + y : `${x} ${y}`;
const BOX = /^\[(.)\]\s+/u;
const SUBMIT_CURSOR = /^[\s│]*❯\s+Submit\s*$/;
const TAB_ROW = /^←\s.*\bSubmit\s+→$/;

const WIDE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]/u;
function cells(s: string): number {
  let n = 0;
  for (const ch of s) n += WIDE.test(ch) ? 2 : 1;
  return n;
}

function splitJoinedRules(lines: string[]): string[] {
  return lines.flatMap((l) => {
    const m = /^(\s*(?:─{10,}|╌{10,}))([^─╌].*)$/.exec(l);
    return m?.[1] !== undefined && (m[2]?.trim() ?? '') !== '' ? [m[1], m[2] ?? ''] : [l];
  });
}

function windowWidth(lines: readonly string[]): number {
  const lens = new Map<number, number>();
  for (const l of lines) {
    const t = l.trimEnd();
    if (/^\s*(?:─{10,}|╌{10,})$/.test(t)) lens.set(cells(t), (lens.get(cells(t)) ?? 0) + 1);
  }
  return [...lens].sort((x, y) => y[1] - x[1] || y[0] - x[0]).at(0)?.[0] ?? 0;
}

function splitPaddedRows(lines: string[]): string[] {
  const width = windowWidth(lines);
  if (width < 20) return lines;
  return lines.flatMap((l) => {
    const out: string[] = [];
    let rest = l;
    while (cells(rest) > width) {
      let n = 0;
      let cut = 0;
      for (const ch of rest) {
        const w = WIDE.test(ch) ? 2 : 1;
        if (n + w > width) break;
        n += w;
        cut += ch.length;
      }
      const head = rest.slice(0, cut);
      if (!/\s{2}$/.test(head)) break;
      out.push(head.trimEnd());
      rest = rest.slice(cut);
    }
    out.push(rest);
    return out;
  });
}

export function parseScreen(text: string): ScreenState {
  const lines = splitPaddedRows(splitJoinedRules(text.replace(ANSI, '').split('\n')));
  while (lines.length > 0 && !at0(lines, lines.length - 1).trim()) lines.pop();
  const tail = lines.slice(-30);
  const tailText = tail.join('\n');

  const menu = lines.slice(-60);
  const options: MenuOption[] = [];
  let selected = -1;
  let question = '';
  let at = -1;
  let end = -1;
  let start = -1;
  let numbered = false;
  let described = false;
  let onSubmit = false;
  for (let i = menu.length - 1; i >= 0; i--) {
    if (/^[\s│]*❯ \S/.test(at0(menu, i)) || SUBMIT_CURSOR.test(at0(menu, i))) {
      at = i;
      break;
    }
  }
  if (at >= 0) {
    const col = at0(menu, at).indexOf('❯');
    const isOpt = (l: string): boolean =>
      l.length > col + 2 &&
      /^[\s│]*$/.test(l.slice(0, col)) &&
      (l[col] === '❯' || l[col] === ' ') &&
      l[col + 1] === ' ' &&
      /\S/.test(l[col + 2] ?? '');
    const isCont = (l: string): boolean =>
      l.length > col + 3 && /^[\s│]*$/.test(l.slice(0, col + 3)) && /\S/.test(l.slice(col + 3));
    const inMenu = (l: string): boolean => isOpt(l) || isCont(l);
    const isRule = (l: string): boolean => /^\s*─{3,}\s*$/.test(l);
    let a = at,
      b = at;
    while (a - 1 >= 0 && (inMenu(at0(menu, a - 1)) || (isRule(at0(menu, a - 1)) && inMenu(at0(menu, a - 2))))) a--;
    while (a < at && !isOpt(at0(menu, a))) a++;
    start = a;
    while (b + 1 < menu.length && (inMenu(at0(menu, b + 1)) || (isRule(at0(menu, b + 1)) && isOpt(at0(menu, b + 2)))))
      b++;
    end = b;
    const clean = (l: string): string => l.replaceAll('│', ' ').replaceAll(/\s+/g, ' ').trim();
    const heads: string[] = [];
    const width = windowWidth(lines);
    const MARGIN = 3;
    const wrapsFrom = (above: string, line: string): boolean => {
      const rest = line.trim();
      const word = WIDE.test(rest[0] ?? '') ? (rest[0] ?? '') : (/^\S+/.exec(rest)?.[0] ?? '');
      return width === 0 || cells(above.trimEnd()) + 1 + cells(word) > width - MARGIN;
    };
    let labelEnd = '';
    numbered = true;
    for (let i = a; i <= b; i++) {
      const line = at0(menu, i);
      const prev = options.at(-1);
      if (isRule(line)) continue;
      if (i === at && SUBMIT_CURSOR.test(line)) {
        onSubmit = true;
        labelEnd = '';
        continue;
      }
      if (isOpt(line)) {
        const text = clean(line.slice(col + 2));
        if (!text.startsWith(`${String(options.length + 1)}. `)) numbered = false;
        const numberless = text.replace(/^\d+\.\s+/, '');
        const box = BOX.exec(numberless);
        const head = box ? numberless.slice(box[0].length) : numberless;
        options.push(
          box
            ? { n: options.length + 1, label: head, checked: box[1] !== ' ' }
            : { n: options.length + 1, label: head },
        );
        heads.push(head);
        labelEnd = line;
        if (i === at) selected = options.length;
      } else if (prev && labelEnd && wrapsFrom(labelEnd, line)) {
        prev.label += ' ' + clean(line);
        labelEnd = line;
      } else {
        labelEnd = '';
        described = true;
        const words = clean(line);
        const submitRow = words === 'Submit' && options.some((o) => o.checked !== undefined);
        if (prev && !submitRow)
          prev.description = prev.description === undefined ? words : joinWrapped(prev.description, words);
      }
    }
    let q0 = a - 1;
    while (q0 >= 0 && !at0(menu, q0).trim()) q0--;
    const boxed: string[] = [];
    for (let i = q0; i >= 0 && /^\s*│/.test(at0(menu, i)); i--) boxed.unshift(clean(at0(menu, i)));
    if (options.length >= 2 && boxed.length > 0) {
      question = boxed.reduce(joinWrapped);
      for (const [i, o] of options.entries()) o.label = heads[i] ?? o.label;
    } else if (options.length >= 2 && described) {
      const block: string[] = [];
      for (let i = q0; i >= 0 && at0(menu, i).trim() && !isRule(at0(menu, i)); i--) block.unshift(clean(at0(menu, i)));
      question = block.length > 0 ? block.reduce(joinWrapped) : '';
    } else if (options.length >= 2) {
      for (let i = a - 1; i >= Math.max(0, a - 10); i--) {
        const q = at0(menu, i)
          .replaceAll(/[│╭╰─]/g, '')
          .trim();
        if (q && /\?|Do you|Allow|want/i.test(q)) {
          question = q.replace(/^(.*?\?)\s.*$/, '$1');
          break;
        }
      }
    }
  }
  const ruleAbove = start >= 0 && menu.slice(Math.max(0, start - 4), start).some((l) => /^\s*─{10,}\s*$/.test(l));
  const below = menu.slice(end + 1);
  let hinted = numbered && ruleAbove && !below.some((l) => /^[\s│─]*❯/.test(l) || /^[⏺●]/.test(l.trim()));
  if (!hinted && numbered && start >= 0)
    hinted = menu.slice(Math.max(0, start - 12), start).some((l) => TAB_ROW.test(l.trim()));
  if (!hinted && options.length > 0) {
    for (let i = at + 1; i < Math.min(menu.length, end + 6); i++) {
      if (/Esc to cancel|Enter to confirm|Enter to select|to navigate/i.test(at0(menu, i))) {
        hinted = true;
        break;
      }
    }
  }
  const aboveInput = at >= 0 && menu.slice(at + 1).some((l) => /^[\s│]*❯\u00A0/.test(l));
  const multi = options.some((o) => o.checked !== undefined);
  const validMenu = options.length >= 2 && (selected > 0 || (onSubmit && multi)) && hinted && !aboveInput;

  let zone = tail;
  const boxAt = tail.findLastIndex((l) => /^[\s│]*❯\u00A0/.test(l));
  if (boxAt > 0 && /^─{10,}/.test(at0(tail, boxAt - 1).trim())) {
    zone = tail
      .slice(0, boxAt - 1)
      .filter((l) => l.trim())
      .slice(-5);
  }
  const zoneText = zone.filter((l) => /^\S/.test(l)).join('\n');

  const SPIN = /^(\S)\s+(\S[^\n]*…\s*\((?:[^()\n]*?\s)?(?:\d+h\s*)?(?:\d+m\s*)?\d+s\b[^\n]*\))/;
  let live = '';
  for (let i = zone.length - 1; i >= 0; i--) {
    const line = at0(zone, i);
    if (!/^\S/.test(line)) continue;
    const m = SPIN.exec(line.trim());
    if (m) {
      live = (m[2] ?? '').replaceAll(/\s+/g, ' ').trim();
      break;
    }
  }

  const inputBox = tail.some((l) => /^[\s│]*❯\u00A0/.test(l));
  const promptText = !inputBox && /Do you want to|Enter to confirm · Esc/i.test(tailText);

  const hasBox = /─{10,}/.test(tailText) && tail.some((l) => /^[\s│─]*❯/.test(l));

  let state: ScreenState['state'];
  if (validMenu || promptText) state = 'needs';
  else if (
    /esc to interrupt|ctrl\+c to interrupt/i.test(zoneText) ||
    /^\S\s+\S[^\n]*…\s*\((?:[^()\n]*?\s)?(\d+h\s*)?(\d+m\s*)?\d+s\b/m.test(zoneText)
  )
    state = 'working';
  else if (!hasBox) state = 'starting';
  else state = 'idle';

  let background = false;
  if (boxAt >= 0) {
    const below = tail.slice(boxAt + 1);
    const rule = below.findIndex((l) => /^─{10,}/.test(l.trim()));
    if (rule >= 0) {
      const footer = below.slice(rule + 1);
      background = footer.some(
        (l) => /(?:^|·)\s*\d+\s+(?:shells?|background tasks?)\s*(?:·|$)/.test(l.trim()) || /^\s*◯\s+\S/.test(l),
      );
    }
  }

  let last = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = at0(lines, i).trim();
    if (/^[⏺●]/.test(l)) {
      last = l.replace(/^[⏺●]\s*/, '');
      break;
    }
  }
  return {
    state,
    last,
    options: validMenu ? options.map(menuOption) : [],
    selected,
    question: state === 'needs' ? question : '',
    live: state === 'working' ? live : '',
    background,
    multi: validMenu && multi,
    onSubmit: validMenu && onSubmit,
  };
}

function menuOption(o: MenuOption): MenuOption {
  const out: MenuOption = { n: o.n, label: o.label };
  if (o.description !== undefined && o.description !== '') out.description = o.description;
  if (o.checked !== undefined) out.checked = o.checked;
  return out;
}

export function inputBoxText(screen: string): string {
  const lines = screen
    .replace(ANSI, '')
    .replaceAll(/[ \t]*(─{10,})[ \t]*/g, '\n$1\n')
    .split('\n');
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^─{10,}/.test(at0(lines, i).trim())) {
      end = i;
      break;
    }
  }
  if (end < 0) return '';
  let start = -1;
  for (let i = end - 1; i >= 0; i--) {
    if (/^─{10,}/.test(at0(lines, i).trim())) {
      start = i;
      break;
    }
  }
  if (start < 0) return '';
  const text = lines
    .slice(start + 1, end)
    .join(' ')
    .replace(/^\s*❯\s?/, '')
    .trim();
  return /^Try ".*"$/.test(text) ? '' : text;
}

export interface Cell {
  ch: string;
  dim: boolean;
  inv: boolean;
  gray: boolean;
}

export function styledLines(screen: string): Cell[][] {
  const text = screen.replaceAll(new RegExp(String.raw`${ESC}\][^\u0007${ESC}]*(?:\u0007|${ESC}\\)`, 'g'), '');
  const sgr = new RegExp(String.raw`${ESC}\[([\d;:]*)m|${ESC}\[[\d;?]*[A-Za-z]`, 'y');
  const lines: Cell[][] = [[]];
  let dim = false;
  let inverse = false;
  let gray = false;
  for (let i = 0; i < text.length;) {
    sgr.lastIndex = i;
    const m = sgr.exec(text);
    if (m) {
      const params = (m[1] ?? 'x').split(';');
      for (let k = 0; k < params.length; k++) {
        const p = params[k] ?? '';
        if (p === '' || p === '0') dim = inverse = gray = false;
        else if (p === '22') dim = false;
        else if (p === '2') dim = true;
        else if (p === '7') inverse = true;
        else if (p === '27') inverse = false;
        else if (p === '90') gray = true;
        else if (p === '39' || /^3[0-7]$/.test(p) || /^9[1-7]$/.test(p)) gray = false;
        else if (/^[345]8$/.test(p)) {
          if (p === '38') gray = false;
          k += params[k + 1] === '5' ? 2 : params[k + 1] === '2' ? 4 : 0;
        }
      }
      i += m[0].length;
      continue;
    }
    const ch = String.fromCodePoint(text.codePointAt(i) ?? 0);
    if (ch === '\n') lines.push([]);
    else lines.at(-1)?.push({ ch, dim, inv: inverse, gray });
    i += ch.length;
  }
  return lines;
}

export function draftText(screen: string): string {
  const lines = styledLines(screen);
  const plain = lines.map((l) => l.map((c) => c.ch).join(''));
  const rules = plain.flatMap((l, i) => (/^─{10,}/.test(l.trim()) ? [i] : []));
  const end = rules.at(-1) ?? -1;
  const start = rules.at(-2) ?? -1;
  if (start < 0) return '';
  const box = lines
    .slice(start + 1, end)
    .flatMap((l, i) => (i ? [{ ch: ' ', dim: false, inv: false, gray: false }, ...l] : l));
  const at = box.findIndex((c) => c.ch === '❯');
  if (at < 0) return '';
  const rest = box.slice(at + 1);
  const typed = (c: Cell, i: number): boolean => !c.dim && c.ch.trim() !== '' && !(c.inv && rest[i + 1]?.dim === true);
  if (!rest.some(typed)) return '';
  return rest
    .map((c) => c.ch)
    .join('')
    .replaceAll(/\s+/g, ' ')
    .trim();
}
