export interface Closable {
  id: string;
  name: string;
  state: string;
}

export const UNDO_MS = 5000;

export const busy = (s: Closable): boolean => s.state === 'working' || s.state === 'needs';

const why = (s: Closable): string =>
  s.state === 'working' ? 'still working' : s.state === 'needs' ? 'waiting for your answer' : '';

export interface CloseQuestion {
  title: string;
  text: string;
  button: string;
}

const SAVED = 'Each conversation is saved: you can resume it later from New Session.';

export function closeQuestion(list: Closable[], many: boolean): CloseQuestion | null {
  if (list.length === 0) return null;
  const [one] = list;
  if (!many && list.length === 1 && one) {
    if (!busy(one)) return null;
    return {
      title: `Close “${one.name}”?`,
      text: `It is ${why(one)}. Closing stops it. The conversation is saved: you can resume it later from New Session.`,
      button: 'Close Session',
    };
  }
  const n = list.length;
  const lines = list.map((s) => (busy(s) ? `• ${s.name} (${why(s)})` : `• ${s.name}`));
  return {
    title: n === 1 ? 'Close 1 session?' : `Close ${String(n)} sessions?`,
    text: `${lines.join('\n')}\n\n${SAVED}`,
    button: n === 1 ? 'Close Session' : `Close ${String(n)} Sessions`,
  };
}

export const undoText = (list: Closable[]): string =>
  list.length === 1 && list[0] ? `Closed “${list[0].name}”` : `Closed ${String(list.length)} sessions`;

export class PendingClose {
  private ids: string[] = [];
  private readonly sent = new Set<string>();
  private listed: Set<string> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private readonly send: (ids: string[]) => void;
  private readonly changed: () => void;
  private readonly ms: number;

  constructor(send: (ids: string[]) => void, changed: () => void, ms = UNDO_MS) {
    this.send = send;
    this.changed = changed;
    this.ms = ms;
  }

  hides(id: string): boolean {
    return this.ids.includes(id) || this.sent.has(id);
  }

  get active(): boolean {
    return this.ids.length > 0;
  }

  start(ids: string[]): void {
    this.flush();
    if (ids.length === 0) return;
    this.ids = [...ids];
    this.timer = setTimeout(() => {
      this.flush();
    }, this.ms);
    this.changed();
  }

  undo(): void {
    if (!this.active) return;
    clearTimeout(this.timer);
    this.ids = [];
    this.changed();
  }

  flush(): void {
    if (!this.active) return;
    clearTimeout(this.timer);
    const listed = this.listed;
    const ids = listed ? this.ids.filter((id) => listed.has(id)) : this.ids;
    this.ids = [];
    for (const id of ids) this.sent.add(id);
    if (ids.length > 0) this.send(ids);
    this.changed();
  }

  seen(listed: Iterable<string>): void {
    this.listed = new Set(listed);
    for (const id of this.sent) if (!this.listed.has(id)) this.sent.delete(id);
  }

  failed(id: string): void {
    if (this.sent.delete(id)) this.changed();
  }
}
