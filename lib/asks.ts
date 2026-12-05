import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { SETTLE_MS } from './hookstate.ts';
import { execSubscription } from './subscriptions.ts';
import { parseAnswer } from './tidy.ts';

const MAX = 200;
const TAIL_MAX = 4000;

export interface Waits {
  kind: 'question' | 'draft';
  text: string;
}

export interface BoxSeen {
  box: string;
  draft: string;
  at: number;
  checked: number;
}

export function needsCapture(seen: BoxSeen | undefined, box: string, now: number): boolean {
  if (!box) return false;
  if (seen?.box !== box) return true;
  return seen.draft === '' && now - seen.checked >= SETTLE_MS;
}

export function seeBox(seen: BoxSeen | undefined, box: string, draft: string | null, now: number): BoxSeen {
  if (draft === null) return seen?.box === box ? seen : { box, draft: '', at: now, checked: now };
  const same = seen?.box === box && seen.draft === draft;
  return { box, draft, at: same ? seen.at : now, checked: now };
}

export function waitsFrom(seen: BoxSeen | undefined, asks: string, now: number): Waits | null {
  if (seen && seen.draft !== '' && now - seen.at >= SETTLE_MS) return { kind: 'draft', text: seen.draft.slice(0, 300) };
  return asks === '' ? null : { kind: 'question', text: asks };
}

export const holdsDraft = (s: { waits?: Waits }): boolean => s.waits?.kind === 'draft';

export function finalText(lines: readonly string[]): string {
  for (let i = lines.length - 1; i >= 0; i--) {
    let j: { type?: unknown; message?: { content?: unknown } };
    try {
      j = JSON.parse(lines[i] ?? '') as typeof j;
    } catch {
      continue;
    }
    if (j.type === 'user') return '';
    if (j.type !== 'assistant') continue;
    const content = j.message?.content;
    if (typeof content === 'string') return content.trim();
    if (!Array.isArray(content)) return '';
    const parts = content as ({ type?: unknown; text?: unknown } | null)[];
    if (parts.some((p) => p?.type === 'tool_use')) return '';
    return parts
      .map((p) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : ''))
      .join('\n')
      .trim();
  }
  return '';
}

const sentences = (line: string): string[] =>
  (line.match(/[^.!?。！？]+[.!?。！？]+|[^.!?。！？]+$/g) ?? []).map((s) => s.trim()).filter(Boolean);

const cut = (s: string): string => (s.length > MAX ? s.slice(0, MAX - 1) + '…' : s);

export function tailOf(reply: string): string {
  const text = reply
    .replaceAll(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm, '')
    .replaceAll(/`[^`\n]*`/g, '')
    .replaceAll(/^\s*>.*$/gm, '')
    .replaceAll(/\b[a-z][\w+.-]*:\/\/\S+/gi, '')
    .replaceAll(/\*\*|__/g, '');
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const tail = paragraphs
    .slice(-2)
    .flatMap((p) => p.split('\n'))
    .map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
    .join('\n');
  return tail.length > TAIL_MAX ? tail.slice(-TAIL_MAX) : tail;
}

function markedQuestion(tail: string): string {
  return cut(
    tail
      .split('\n')
      .flatMap(sentences)
      .findLast((s) => /[?？]$/.test(s)) ?? '',
  );
}

export const questionOf = (reply: string): string => markedQuestion(tailOf(reply));

const ASKS_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    waits: { type: 'boolean', description: "true when the text waits for the owner's answer before the work goes on" },
    question: {
      type: 'string',
      description: 'when waits is true: the sentence that asks, copied word for word from the text; else ""',
    },
  },
  required: ['waits', 'question'],
});

export function asksPrompt(tail: string): string {
  return `A coding agent ended its turn with the text below (the last part of its reply to its owner).
Decide: does the text wait for the owner's answer or decision before the agent goes on? It waits when it
asks the owner something (a question, an offer to do more, a request to confirm, choose or approve), or
says the next step happens only after the owner confirms or approves. Any language, also without a
question mark. It does not wait when it only reports, or tells the owner
what to do later without asking now ("tell me when you have tested it").
When it waits, give the sentence that asks, copied word for word from the text.

Text:
${tail}`;
}

export function parseAsks(answer: unknown, tail = ''): string | null {
  if (answer === null || typeof answer !== 'object') return null;
  const a = answer as { waits?: unknown; question?: unknown };
  if (typeof a.waits !== 'boolean') return null;
  if (!a.waits) return '';
  const flat = (t: string): string => t.replaceAll(/\s+/g, ' ').trim();
  const q = typeof a.question === 'string' ? flat(a.question) : '';
  const own = q !== '' && flat(tail).includes(q);
  return cut((own ? q : (tail.split('\n').at(-1) ?? '')) || '…');
}

export type AsksModel = (prompt: string) => Promise<unknown>;

export interface AsksJudgeOptions {
  file?: string;
  parallel?: number;
  onAnswer?: () => void;
  keep?: number;
  retryMs?: number;
}

const hash = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 32);

export class AsksJudge {
  private readonly answers = new Map<string, string>();
  private readonly started = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly queue: { key: string; tail: string }[] = [];
  private running = 0;
  private readonly model: AsksModel;
  private readonly opts: AsksJudgeOptions;

  constructor(model: AsksModel, opts: AsksJudgeOptions = {}) {
    this.model = model;
    this.opts = opts;
    if ((opts.file ?? '') === '') return;
    try {
      const saved = JSON.parse(fs.readFileSync(opts.file ?? '', 'utf8')) as unknown;
      if (saved !== null && typeof saved === 'object')
        for (const [k, v] of Object.entries(saved)) if (typeof v === 'string') this.answers.set(k, v);
    } catch {}
  }

  of(reply: string): string {
    const tail = tailOf(reply);
    if (!tail) return '';
    const marked = markedQuestion(tail);
    if (marked) return marked;
    const key = hash(tail);
    const known = this.answers.get(key);
    if (known !== undefined) return known;
    if (!this.started.has(key)) {
      this.started.add(key);
      this.queue.push({ key, tail });
      this.next();
    }
    return '';
  }

  get pending(): number {
    return this.running + this.queue.length;
  }

  private next(): void {
    while (this.running < (this.opts.parallel ?? 2)) {
      const job = this.queue.shift();
      if (!job) return;
      this.running++;
      this.model(asksPrompt(job.tail))
        .then(
          (a) => parseAsks(a, job.tail),
          () => null,
        )
        .then((q) => {
          this.running--;
          if (q === null) this.retryLater(job.key);
          else this.keep(job.key, q);
          this.next();
          this.opts.onAnswer?.();
        })
        .catch(() => undefined);
    }
  }

  private retryLater(key: string): void {
    if (this.failed.has(key)) {
      this.answers.set(key, '');
      return;
    }
    this.failed.add(key);
    setTimeout(() => {
      this.started.delete(key);
    }, this.opts.retryMs ?? 60_000).unref();
  }

  private keep(key: string, q: string): void {
    this.answers.set(key, q);
    const file = this.opts.file ?? '';
    if (file === '') return;
    const max = this.opts.keep ?? 1000;
    for (const k of this.answers.keys()) {
      if (this.answers.size <= max) break;
      this.answers.delete(k);
      this.started.delete(k);
    }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${String(process.pid)}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.answers)), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {}
  }
}

export function claudeAsks(cwd: string): AsksModel {
  return (prompt) =>
    new Promise((resolve, reject) => {
      const args = [
        '-p',
        prompt,
        '--model',
        (process.env['CC_ASKS_MODEL'] ?? '') || 'haiku',
        '--output-format',
        'json',
        '--no-session-persistence',
        '--json-schema',
        ASKS_SCHEMA,
        '--strict-mcp-config',
        '--mcp-config',
        JSON.stringify({ mcpServers: {} }),
        '--tools',
        '',
      ];
      fs.mkdirSync(cwd, { recursive: true });
      execSubscription(args, { cwd, timeout: 30_000, maxBuffer: 1024 * 1024 }, (err, out) => {
        const answer = parseAnswer(out);
        if (answer) resolve(answer);
        else reject(new Error('asks: no answer' + (err ? ': ' + (err.message.split('\n')[0] ?? '') : '')));
      });
    });
}
