import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type Lang = 'swift' | 'python' | 'shell' | 'powershell' | 'css' | 'html' | 'yaml' | 'docker';

export interface Span {
  start: number;
  end: number;
  replace?: string;
}

const SWIFT_DIRECTIVE = /^\/\/\s*(?:swift-tools-version|swiftlint:|swift-format-ignore|sourcery:)/;
const HASH_DIRECTIVE =
  /^#\s*(?:-\*-\s*coding|coding[:=]|noqa|type:\s*ignore|pyright:|pragma:|mypy:|fmt:\s*(?:off|on|skip)|isort:|pylint:|shellcheck\s|syntax=|escape=|yaml-language-server:|requires\s)/i;
const MARKUP_DIRECTIVE = /^<!--\s*(?:\[if|<!\[endif|prettier-ignore)/;
const CSS_DIRECTIVE = /^\/\*\s*(?:prettier-ignore|stylelint-)/;

const SKIP_DIRS = /^(?:docs|node_modules|promo\/out)\//;
const HASH_SHEBANG = /^#!.*\b(?:ba|z|da)?sh\b/;
const PY_SHEBANG = /^#!.*\bpython/;

export function langOf(file: string, firstLine: string): Lang | undefined {
  if (SKIP_DIRS.test(file) || file.includes('/node_modules/')) return undefined;
  const base = path.basename(file);
  const ext = path.extname(file);
  if (ext === '.swift') return 'swift';
  if (ext === '.py') return 'python';
  if (ext === '.sh' || ext === '.bash') return 'shell';
  if (ext === '.ps1') return 'powershell';
  if (ext === '.css') return 'css';
  if (ext === '.html') return 'html';
  if (ext === '.yml' || ext === '.yaml') return 'yaml';
  if (base === 'Dockerfile' || base.endsWith('.Dockerfile')) return 'docker';
  if (ext === '') {
    if (HASH_SHEBANG.test(firstLine)) return 'shell';
    if (PY_SHEBANG.test(firstLine)) return 'python';
  }
  return undefined;
}

function lineEnd(t: string, i: number): number {
  const n = t.indexOf('\n', i);
  return n === -1 ? t.length : n;
}

function swiftString(t: string, i: number, hashes: number, out: Span[]): number {
  const multi = t.startsWith('"""', i);
  let j = i + (multi ? 3 : 1);
  const close = (multi ? '"""' : '"') + '#'.repeat(hashes);
  const interp = '\\' + '#'.repeat(hashes) + '(';
  while (j < t.length) {
    if (t.startsWith(interp, j)) {
      j = swiftCode(t, j + interp.length, true, out);
      continue;
    }
    if (t.startsWith(close, j)) return j + close.length;
    if (hashes === 0 && t[j] === '\\') {
      j += 2;
      continue;
    }
    if (!multi && t[j] === '\n') return j;
    j++;
  }
  return j;
}

function swiftCode(t: string, i: number, untilParen: boolean, out: Span[]): number {
  let depth = 0;
  let j = i;
  while (j < t.length) {
    const c = t[j];
    if (c === '/' && t[j + 1] === '/') {
      const end = lineEnd(t, j);
      if (!SWIFT_DIRECTIVE.test(t.slice(j, end))) out.push({ start: j, end });
      j = end;
    } else if (c === '/' && t[j + 1] === '*') {
      let level = 1;
      let k = j + 2;
      while (k < t.length && level > 0) {
        if (t.startsWith('/*', k)) {
          level++;
          k += 2;
        } else if (t.startsWith('*/', k)) {
          level--;
          k += 2;
        } else k++;
      }
      out.push({ start: j, end: k });
      j = k;
    } else if (c === '#' && /^#+"/.test(t.slice(j, j + 8))) {
      let n = 0;
      while (t[j + n] === '#') n++;
      j = swiftString(t, j + n, n, out);
    } else if (c === '"') {
      j = swiftString(t, j, 0, out);
    } else if (c === '(') {
      depth++;
      j++;
    } else if (c === ')') {
      if (untilParen && depth === 0) return j + 1;
      depth--;
      j++;
    } else j++;
  }
  return j;
}

export function swiftComments(t: string): Span[] {
  const out: Span[] = [];
  swiftCode(t, t.startsWith('#!') ? lineEnd(t, 0) : 0, false, out);
  return out;
}

const WORD_BREAK = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>', '{', '}']);

function hashComment(t: string, j: number, out: Span[]): number {
  const end = lineEnd(t, j);
  if (!HASH_DIRECTIVE.test(t.slice(j, end))) out.push({ start: j, end });
  return end;
}

interface Heredoc {
  tag: string;
  strip: boolean;
}

function shellQuoted(t: string, j: number, q: string): number {
  let k = j + 1;
  while (k < t.length && t[k] !== q) k += q === '"' && t[k] === '\\' ? 2 : 1;
  return k + 1;
}

function shellBalanced(t: string, j: number, open: string, close: string): number {
  let depth = 0;
  let k = j;
  while (k < t.length) {
    const c = t[k];
    if (c === '\\') k += 2;
    else if (c === "'" || c === '"') k = shellQuoted(t, k, c);
    else {
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) return k + 1;
      }
      k++;
    }
  }
  return k;
}

function shellDouble(t: string, j: number, docs: Heredoc[], out: Span[]): number {
  let k = j + 1;
  while (k < t.length && t[k] !== '"') {
    if (t[k] === '\\') k += 2;
    else if (t.startsWith('$((', k)) k = shellBalanced(t, k + 1, '(', ')');
    else if (t.startsWith('$(', k)) k = shellCode(t, k + 2, true, docs, out);
    else if (t.startsWith('${', k)) k = shellBalanced(t, k + 1, '{', '}');
    else if (t[k] === '`') k = shellQuoted(t, k, '`');
    else k++;
  }
  return k + 1;
}

function heredocBodies(t: string, j: number, docs: Heredoc[]): number {
  let k = j;
  while (docs.length > 0 && k < t.length) {
    const doc = docs[0];
    if (!doc) break;
    const end = lineEnd(t, k);
    const line = t.slice(k, end);
    if ((doc.strip ? line.replace(/^\t+/, '') : line) === doc.tag) docs.shift();
    k = end + 1;
  }
  return k;
}

function shellCode(t: string, i: number, untilParen: boolean, docs: Heredoc[], out: Span[]): number {
  let depth = 0;
  let j = i;
  while (j < t.length) {
    const c = t[j] ?? '';
    const prev = j === 0 ? '\n' : (t[j - 1] ?? '\n');
    if (c === '\n') {
      j = docs.length > 0 ? heredocBodies(t, j + 1, docs) : j + 1;
    } else if (c === '\\') j += 2;
    else if (c === "'") j = shellQuoted(t, j, "'");
    else if (c === '$' && t[j + 1] === "'") {
      let k = j + 2;
      while (k < t.length && t[k] !== "'") k += t[k] === '\\' ? 2 : 1;
      j = k + 1;
    } else if (c === '"') j = shellDouble(t, j, docs, out);
    else if (t.startsWith('$((', j)) j = shellBalanced(t, j + 1, '(', ')');
    else if (t.startsWith('$(', j)) j = shellCode(t, j + 2, true, docs, out);
    else if (t.startsWith('${', j)) j = shellBalanced(t, j + 1, '{', '}');
    else if (c === '$') j += /[#?!$@*0-9-]/.test(t[j + 1] ?? '') ? 2 : 1;
    else if (c === '`') j = shellQuoted(t, j, '`');
    else if (t.startsWith('<<<', j)) j += 3;
    else if (t.startsWith('<<', j)) {
      const m = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([A-Za-z_0-9]+))/.exec(t.slice(j, j + 200));
      if (m) {
        docs.push({ tag: m[2] ?? m[3] ?? m[4] ?? '', strip: m[1] === '-' });
        j += m[0].length;
      } else j += 2;
    } else if (c === '(') {
      depth++;
      j++;
    } else if (c === ')') {
      if (untilParen && depth === 0) return j + 1;
      depth--;
      j++;
    } else if (c === '#' && WORD_BREAK.has(prev)) j = hashComment(t, j, out);
    else j++;
  }
  return j;
}

export function shellComments(t: string): Span[] {
  const out: Span[] = [];
  shellCode(t, t.startsWith('#!') ? lineEnd(t, 0) : 0, false, [], out);
  return out;
}

export function powershellComments(t: string): Span[] {
  const out: Span[] = [];
  let j = t.startsWith('#!') ? lineEnd(t, 0) : 0;
  while (j < t.length) {
    const c = t[j] ?? '';
    const prev = j === 0 ? '\n' : (t[j - 1] ?? '\n');
    if (t.startsWith('<#', j)) {
      const e = t.indexOf('#>', j + 2);
      const end = e === -1 ? t.length : e + 2;
      out.push({ start: j, end });
      j = end;
    } else if (/^@["']\r?\n/.test(t.slice(j, j + 4))) {
      const q = t[j + 1] ?? '"';
      const close = t.indexOf(`\n${q}@`, j + 2);
      j = close === -1 ? t.length : close + 3;
    } else if (c === "'") {
      const e = t.indexOf("'", j + 1);
      j = e === -1 ? t.length : e + 1;
    } else if (c === '"') {
      let k = j + 1;
      while (k < t.length && t[k] !== '"') k += t[k] === '`' ? 2 : 1;
      j = k + 1;
    } else if (c === '`') j += 2;
    else if (c === '#' && WORD_BREAK.has(prev)) j = hashComment(t, j, out);
    else j++;
  }
  return out;
}

export function cssComments(t: string, from = 0, to = t.length): Span[] {
  const out: Span[] = [];
  let j = from;
  while (j < to) {
    const c = t[j];
    if (c === '"' || c === "'") {
      let k = j + 1;
      while (k < to && t[k] !== c && t[k] !== '\n') k += t[k] === '\\' ? 2 : 1;
      j = k + 1;
    } else if (c === '/' && t[j + 1] === '*') {
      const e = t.indexOf('*/', j + 2);
      const end = e === -1 ? to : e + 2;
      if (!CSS_DIRECTIVE.test(t.slice(j, end))) out.push({ start: j, end });
      j = end;
    } else j++;
  }
  return out;
}

export function htmlComments(t: string): Span[] {
  const out: Span[] = [];
  let j = 0;
  const lower = t.toLowerCase();
  while (j < t.length) {
    if (t.startsWith('<!--', j)) {
      const e = t.indexOf('-->', j + 4);
      const end = e === -1 ? t.length : e + 3;
      if (!MARKUP_DIRECTIVE.test(t.slice(j, end))) out.push({ start: j, end });
      j = end;
    } else if (lower.startsWith('<style', j) || lower.startsWith('<script', j)) {
      const tag = lower.startsWith('<style', j) ? 'style' : 'script';
      const open = t.indexOf('>', j);
      const close = lower.indexOf(`</${tag}`, open);
      const end = close === -1 ? t.length : close;
      if (tag === 'style' && open !== -1) out.push(...cssComments(t, open + 1, end));
      j = end + 1;
    } else j++;
  }
  return out;
}

export function yamlComments(t: string): Span[] {
  const out: Span[] = [];
  let block = -1;
  let pos = 0;
  for (const line of t.split('\n')) {
    const start = pos;
    pos += line.length + 1;
    const indent = line.length - line.trimStart().length;
    if (block >= 0) {
      if (line.trim() === '' || indent > block) continue;
      block = -1;
    }
    let quote = '';
    let code = line;
    for (let k = 0; k < line.length; k++) {
      const c = line[k] ?? '';
      const prev = k === 0 ? ' ' : (line[k - 1] ?? ' ');
      if (quote !== '') {
        if (quote === '"' && c === '\\') k++;
        else if (c === quote) quote = '';
      } else if ((c === '"' || c === "'") && /[\s:[{,-]/.test(prev)) quote = c;
      else if (c === '#' && /\s/.test(prev)) {
        if (!HASH_DIRECTIVE.test(line.slice(k))) out.push({ start: start + k, end: start + line.length });
        code = line.slice(0, k);
        break;
      }
    }
    if (/(?:^|[:-])\s*[|>][-+0-9]*\s*$/.test(code)) block = indent;
  }
  return out;
}

export function dockerComments(t: string): Span[] {
  const out: Span[] = [];
  let pos = 0;
  for (const line of t.split('\n')) {
    const k = line.length - line.trimStart().length;
    if (line[k] === '#' && !HASH_DIRECTIVE.test(line.slice(k))) out.push({ start: pos + k, end: pos + line.length });
    pos += line.length + 1;
  }
  return out;
}

const PYTHON = String.raw`
import ast, json, re, sys, tokenize, io
DIRECTIVE = re.compile(sys.argv[1], re.I)
def u16(s):
    return len(s.encode("utf-16-le")) // 2
res = {}
for f in json.load(sys.stdin):
    src = open(f, encoding="utf-8").read()
    parts = src.split("\n")
    lines = [p + "\n" for p in parts[:-1]] + [parts[-1]]
    starts = [0]
    for l in lines:
        starts.append(starts[-1] + u16(l))
    def off(row, col):
        return starts[row - 1] + u16(lines[row - 1][:col])
    def boff(row, col):
        return off(row, len(lines[row - 1].encode("utf-8")[:col].decode("utf-8", "ignore")))
    spans = []
    try:
        for tok in tokenize.generate_tokens(io.StringIO(src).readline):
            if tok.type != tokenize.COMMENT:
                continue
            if tok.start[0] == 1 and tok.string.startswith("#!"):
                continue
            if DIRECTIVE.match(tok.string):
                continue
            spans.append([off(*tok.start), off(*tok.end), None])
        for node in ast.walk(ast.parse(src)):
            if not isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            body = node.body
            if body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant) and isinstance(body[0].value.value, str):
                d = body[0]
                spans.append([boff(d.lineno, d.col_offset), boff(d.end_lineno, d.end_col_offset), "pass" if len(body) == 1 and not isinstance(node, ast.Module) else None])
    except (SyntaxError, tokenize.TokenError) as e:
        spans = [[0, 0, "error: " + str(e)]]
    res[f] = spans
json.dump(res, sys.stdout)
`;

export function pythonComments(files: string[]): Map<string, Span[]> {
  const result = new Map<string, Span[]>();
  if (files.length === 0) return result;
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- python3 from the user's PATH, like npm run test:brain
  const r = spawnSync('python3', ['-I', '-c', PYTHON, HASH_DIRECTIVE.source], {
    input: JSON.stringify(files),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`python3 failed: ${r.stderr}`);
  const parsed = JSON.parse(r.stdout) as Record<string, [number, number, string | null][]>;
  for (const [file, spans] of Object.entries(parsed)) {
    result.set(
      file,
      spans.map(([start, end, replace]) => (replace === null ? { start, end } : { start, end, replace })),
    );
  }
  return result;
}

export function commentsOf(lang: Exclude<Lang, 'python'>, text: string): Span[] {
  switch (lang) {
    case 'swift':
      return swiftComments(text);
    case 'shell':
      return shellComments(text);
    case 'powershell':
      return powershellComments(text);
    case 'css':
      return cssComments(text);
    case 'html':
      return htmlComments(text);
    case 'yaml':
      return yamlComments(text);
    case 'docker':
      return dockerComments(text);
  }
}

export function strip(t: string, spans: Span[]): string {
  const removed = new Uint8Array(t.length);
  const insert = new Map<number, string>();
  for (const s of spans) {
    removed.fill(1, s.start, s.end);
    if (s.replace !== undefined) insert.set(s.start, s.replace);
  }
  const lines: { text: string; touched: boolean }[] = [];
  let cur = '';
  let touched = false;
  for (let i = 0; i <= t.length; i++) {
    const ins = insert.get(i);
    if (ins !== undefined) cur += ins;
    if (i === t.length) break;
    const ch = t[i] ?? '';
    if (removed[i] === 1) {
      touched = true;
    } else if (ch === '\n') {
      lines.push({ text: cur, touched });
      cur = '';
      touched = false;
    } else cur += ch;
  }
  lines.push({ text: cur, touched });
  const out: string[] = [];
  let dropped = false;
  for (const [idx, l] of lines.entries()) {
    const last = idx === lines.length - 1;
    if (l.touched && l.text.trim() === '') {
      dropped = true;
      continue;
    }
    const text = l.touched ? l.text.trimEnd() : l.text;
    const prevBlank = out.length === 0 || (out.at(-1) ?? '').trim() === '';
    if (dropped && last && text === '' && out.length > 0 && (out.at(-1) ?? '').trim() === '') out.pop();
    else if (dropped && !last && text.trim() === '' && prevBlank) {
      dropped = false;
      continue;
    }
    out.push(text);
    dropped = false;
  }
  return out.join('\n');
}

function lineOf(t: string, i: number): number {
  let n = 1;
  for (let k = 0; k < i; k++) if (t[k] === '\n') n++;
  return n;
}

function read(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

export function scan(files: string[]): Map<string, { lang: Lang; text: string; spans: Span[] }> {
  const found = new Map<string, { lang: Lang; text: string; spans: Span[] }>();
  const py: string[] = [];
  const texts = new Map<string, string>();
  for (const file of files) {
    const text = read(file);
    if (text === undefined) continue;
    const lang = langOf(file, text.slice(0, lineEnd(text, 0)));
    if (lang === undefined) continue;
    texts.set(file, text);
    if (lang === 'python') py.push(file);
    else found.set(file, { lang, text, spans: commentsOf(lang, text) });
  }
  for (const [file, spans] of pythonComments(py)) {
    found.set(file, { lang: 'python', text: texts.get(file) ?? '', spans });
  }
  return found;
}

function gitFiles(): string[] {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- git comes from the user's PATH by design
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((f) => f !== '');
}

function main(argv: string[]): number {
  const fix = argv.includes('--fix');
  const named = argv.filter((a) => !a.startsWith('--'));
  const found = scan(named.length > 0 ? named : gitFiles());
  const perLang = new Map<string, number>();
  const report: string[] = [];
  for (const [file, { lang, text, spans }] of found) {
    if (spans.length === 0) continue;
    const error = spans.find((s) => s.replace?.startsWith('error: ') === true);
    if (error) {
      report.push(`${file}: cannot parse (${error.replace ?? ''})`);
      continue;
    }
    perLang.set(lang, (perLang.get(lang) ?? 0) + spans.length);
    if (fix) writeFileSync(file, strip(text, spans));
    else
      for (const s of spans)
        report.push(`${file}:${String(lineOf(text, s.start))}: ${text.slice(s.start, s.end).split('\n')[0] ?? ''}`);
  }
  for (const line of report.slice(0, 200)) console.log(`  ${line}`);
  if (report.length > 200) console.log(`  ... and ${String(report.length - 200)} more`);
  const counts = [...perLang].map(([l, n]) => `${l} ${String(n)}`).join(', ');
  if (fix) {
    console.log(`comments: removed ${counts === '' ? 'none' : counts}`);
    return report.length > 0 ? 1 : 0;
  }
  if (report.length === 0) {
    console.log(`comments: OK, no comments in ${String(found.size)} code files (TypeScript: eslint thoth/no-comments)`);
    return 0;
  }
  console.log(`comments: FAIL, ${counts}. No comments in code (CLAUDE.md); fix: node scripts/lint-comments.mts --fix`);
  return 1;
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) process.exit(main(process.argv.slice(2)));
