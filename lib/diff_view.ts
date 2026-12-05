import { Worker } from 'node:worker_threads';

import { tokenLines } from './highlight.ts';
import { lineDiff, MAX_COMPUTATION_MS, type LineChange } from './vsdiff.ts';

export interface Colors {
  palette: [string, string][];
  old: number[][];
  new: number[][];
}

export interface FileDiff {
  old: string[];
  new: string[];
  changes: LineChange[];
  colors?: Colors;
  added: number;
  removed: number;
  hitTimeout?: true;
  noNewlineAtEnd?: 'old' | 'new';
}

export const MAX_HIGHLIGHT = 2 * 1024 * 1024;
export const MAX_TOKENIZE_LINE = 20_000;

const splitLines = (s: string): string[] => {
  if (s === '') return [];
  const lines = s.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

async function colorLines(
  oldText: string,
  newText: string,
  oldLines: readonly string[],
  newLines: readonly string[],
  lang: string,
): Promise<Colors | undefined> {
  if (oldText.length + newText.length > MAX_HIGHLIGHT) return undefined;
  const palette: [string, string][] = [['', '']];
  const index = new Map<string, number>([['\u0000', 0]]);
  const one = async (text: string, lines: readonly string[]): Promise<number[][]> => {
    if (text === '') return [];
    const t = await tokenLines(text, lang, MAX_TOKENIZE_LINE);
    return lines.map((_, i) => {
      const flat: number[] = [];
      for (const p of t[i] ?? []) {
        const key = `${p.light}\u0000${p.dark}`;
        let k = index.get(key);
        if (k === undefined) {
          k = palette.length;
          palette.push([p.light, p.dark]);
          index.set(key, k);
        }
        if (flat.length > 0 && flat.at(-1) === k) flat[flat.length - 2] = (flat.at(-2) ?? 0) + p.text.length;
        else flat.push(p.text.length, k);
      }
      return flat;
    });
  };
  const [o, n] = await Promise.all([one(oldText, oldLines), one(newText, newLines)]);
  return { palette, old: o, new: n };
}

export function diffView(oldText: string, newText: string, timeoutMs = MAX_COMPUTATION_MS): FileDiff {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const d = lineDiff(oldLines, newLines, timeoutMs);
  const endsOld = oldText === '' || oldText.endsWith('\n');
  const endsNew = newText === '' || newText.endsWith('\n');
  return {
    old: oldLines,
    new: newLines,
    changes: d.changes,
    added: d.changes.reduce((s, c) => s + c.n[1] - c.n[0], 0),
    removed: d.changes.reduce((s, c) => s + c.o[1] - c.o[0], 0),
    ...(d.hitTimeout ? { hitTimeout: true as const } : {}),
    ...(endsOld === endsNew ? {} : { noNewlineAtEnd: endsOld ? ('new' as const) : ('old' as const) }),
  };
}

export function fileColors(oldText: string, newText: string, lang: string): Promise<Colors | undefined> {
  return colorLines(oldText, newText, splitLines(oldText), splitLines(newText), lang);
}

export const JOB_LIMIT_MS = 15_000;
export const MAX_WAITING = 8;

export class QueueFull extends Error {}

interface Job {
  key: string;
  msg: object;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export class JobQueue {
  private worker: Worker | null = null;
  private ready: Promise<void> = Promise.resolve();
  private running: (Job & { timer: NodeJS.Timeout }) | null = null;
  private readonly queue: Job[] = [];

  private readonly limitMs: number;

  constructor(limitMs = JOB_LIMIT_MS) {
    this.limitMs = limitMs;
  }

  run<T>(key: string, msg: object): { done: Promise<T>; cancel: () => void } {
    let job: Job | undefined;
    const done = new Promise<T>((resolve, reject) => {
      job = { key, msg, resolve: resolve as (v: unknown) => void, reject };
    });
    const j = job as unknown as Job;
    const same = this.queue.findIndex((q) => q.key === key);
    if (same >= 0) this.queue.splice(same, 1)[0]?.reject(new Error('replaced by a newer request'));
    if (this.queue.length >= MAX_WAITING) j.reject(new QueueFull('too many diff jobs are waiting'));
    else {
      this.queue.push(j);
      this.next();
    }
    const cancel = (): void => {
      const i = this.queue.indexOf(j);
      if (i >= 0) this.queue.splice(i, 1)[0]?.reject(new Error('cancelled'));
    };
    return { done, cancel };
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('diff_worker.ts', import.meta.url));
    let markReady = (): void => undefined;
    this.ready = new Promise((resolve) => {
      markReady = resolve;
    });
    w.on('message', (m: { ready?: true; result?: unknown; error?: string }) => {
      if (m.ready === true) {
        markReady();
        return;
      }
      if (this.worker !== w) return;
      this.finish(m.error === undefined ? null : new Error(m.error), m.result);
    });
    const fail = (e: Error): void => {
      if (this.worker !== w) return;
      this.worker = null;
      this.finish(e, undefined);
    };
    w.on('error', fail);
    w.on('exit', (code) => {
      fail(new Error(`diff worker exited (${String(code)})`));
    });
    w.unref();
    this.worker = w;
    return w;
  }

  private finish(error: Error | null, result: unknown): void {
    const r = this.running;
    if (!r) return;
    clearTimeout(r.timer);
    this.running = null;
    if (error) r.reject(error);
    else r.resolve(result);
    this.next();
  }

  private next(): void {
    if (this.running) return;
    const j = this.queue.shift();
    if (!j) {
      this.worker?.unref();
      return;
    }
    const w = this.getWorker();
    w.ref();
    const running = { ...j, timer: setTimeout(() => undefined, 0) };
    this.running = running;
    w.postMessage(j.msg);
    void this.ready.then(() => {
      if (this.running !== running) return;
      clearTimeout(running.timer);
      running.timer = setTimeout(() => {
        if (this.worker === w) this.worker = null;
        void w.terminate();
        this.finish(new Error(`the diff job took longer than ${String(this.limitMs / 1000)} s`), undefined);
      }, this.limitMs);
      running.timer.unref();
    });
  }

  async stop(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    for (const j of this.queue.splice(0)) j.reject(new Error('stopped'));
    if (this.running) this.finish(new Error('stopped'), undefined);
    if (w) await w.terminate();
  }
}

const diffs = new JobQueue();
const colors = new JobQueue();

export const diffInWorker = (
  oldText: string,
  newText: string,
  key = '',
): { done: Promise<FileDiff>; cancel: () => void } =>
  diffs.run<FileDiff>(key, { job: 'diff', oldText, newText, lang: '' });
export function colorsInWorker(
  oldText: string,
  newText: string,
  lang: string,
  key = '',
): { done: Promise<Colors | null>; cancel: () => void } {
  const r = colors.run<Colors | undefined>(key, { job: 'colors', oldText, newText, lang });
  return { done: r.done.then((c) => c ?? null), cancel: r.cancel };
}

export async function stopDiffWorker(): Promise<void> {
  await Promise.all([diffs.stop(), colors.stop()]);
}
