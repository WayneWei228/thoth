export interface Pickable {
  id: string;
  name?: string;
  device?: string;
  state: string;
  offline?: boolean;
}

export const canTick = (s: Pickable, scope = ''): boolean => (s.device ?? '') === scope;

export class SelectMode {
  selecting = false;
  scope = '';
  checked = new Set<string>();
  hints = new Map<string, string>();
  aiTicked = new Set<string>();

  setSelecting(on: boolean, checked: Iterable<string> = [], scope = ''): void {
    this.selecting = on;
    this.scope = on ? scope : '';
    this.checked = on ? new Set(checked) : new Set();
    if (!on) {
      this.hints = new Map();
      this.aiTicked = new Set();
    }
  }

  tickable(s: Pickable): boolean {
    return canTick(s, this.scope);
  }

  toggle(id: string): void {
    if (!this.checked.delete(id)) this.checked.add(id);
    this.aiTicked.delete(id);
  }

  checkAll(list: Pickable[]): void {
    const ids = list.filter((s) => this.tickable(s)).map((s) => s.id);
    const all = ids.length === this.checked.size && ids.every((id) => this.checked.has(id));
    this.checked = all ? new Set() : new Set(ids);
    this.aiTicked = new Set();
  }

  reload(list: Pickable[]): void {
    const ids = new Set(list.map((s) => s.id));
    for (const id of this.checked) if (!ids.has(id)) this.checked.delete(id);
    if (this.selecting && !list.some((s) => this.tickable(s) && s.offline !== true)) this.setSelecting(false);
    for (const s of list)
      if (this.aiTicked.has(s.id) && (s.state === 'working' || s.state === 'needs')) {
        this.checked.delete(s.id);
        this.aiTicked.delete(s.id);
      }
  }

  barText(): string {
    const n = this.checked.size;
    if (n > 0) return `${String(n)} selected`;
    return this.hints.size === 0 ? 'Tick sessions to close' : 'AI: nothing to close';
  }

  closeTitle(): string {
    const n = this.checked.size;
    return n === 0 ? 'Close' : `Close ${String(n)}`;
  }

  allTitle(list: Pickable[]): string {
    const n = this.checked.size;
    return n > 0 && n === list.filter((s) => this.tickable(s)).length ? 'None' : 'All';
  }
}

export const closeIds = (list: Pickable[], sel: SelectMode): string[] =>
  list.filter((s) => sel.tickable(s) && sel.checked.has(s.id)).map((s) => s.id);

export function nextRow(rows: { id: string; tick: boolean }[], current: string | null, dir: 1 | -1): string | null {
  const i = current === null ? -1 : rows.findIndex((r) => r.id === current);
  const ticks = rows.filter((r) => r.tick);
  if (i < 0) return (dir === 1 ? ticks[0] : ticks.at(-1))?.id ?? null;
  for (let j = i + dir; j >= 0 && j < rows.length; j += dir) if (rows[j]?.tick === true) return rows[j]?.id ?? null;
  return rows[i]?.tick === true ? current : null;
}

export interface SelectHooks {
  sessions: () => Pickable[];
  render: () => void;
  close: (ids: string[]) => Promise<boolean>;
}

export function mountBar(sel: SelectMode, hooks: SelectHooks): { update: () => void } {
  const bar = document.createElement('div');
  bar.id = 'select-bar';
  bar.className = 'select-bar hidden';
  bar.dataset['testid'] = 'sidebar.selectBar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Select sessions');
  const lbl = document.createElement('span');
  lbl.className = 'sb-label';
  lbl.setAttribute('aria-live', 'polite');
  const mk = (text: string, testid: string, fn: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn small';
    b.textContent = text;
    b.dataset['testid'] = testid;
    b.addEventListener('click', fn);
    return b;
  };
  const all = mk('All', 'sidebar.selectAll', () => {
    sel.checkAll(hooks.sessions());
    hooks.render();
  });
  const close = mk('Close', 'sidebar.closeSelected', () => {
    const ids = closeIds(hooks.sessions(), sel);
    const scope = sel.scope;
    void hooks.close(ids).then((closed) => {
      if (!closed) return;
      sel.setSelecting(false);
      hooks.render();
      focusSelect(scope);
    });
  });
  const done = mk('Done', 'sidebar.selectDone', () => {
    const scope = sel.scope;
    sel.setSelecting(false);
    hooks.render();
    focusSelect(scope);
  });
  bar.append(lbl, all, close, done);
  document.querySelector('#sidebar')?.append(bar);
  return {
    update: (): void => {
      bar.classList.toggle('hidden', !sel.selecting);
      lbl.textContent = sel.barText();
      close.textContent = sel.closeTitle();
      close.disabled = sel.checked.size === 0;
      all.textContent = sel.allTitle(hooks.sessions());
    },
  };
}

function focusSelect(scope: string): void {
  document.querySelector<HTMLElement>(`#rows .side-h-btn[data-scope="${CSS.escape(scope)}"]`)?.focus();
}

export function asCheckRow(b: HTMLButtonElement, s: Pickable, sel: SelectMode): void {
  b.classList.remove('sel');
  if (!sel.tickable(s)) {
    b.classList.add('no-tick');
    return;
  }
  const on = sel.checked.has(s.id);
  b.setAttribute('role', 'checkbox');
  b.setAttribute('aria-checked', String(on));
  b.classList.add('ticking');
  const box = document.createElement('span');
  box.className = 'tick' + (on ? ' on' : '');
  box.dataset['testid'] = `select.${s.name ?? s.id}`;
  box.setAttribute('aria-hidden', 'true');
  b.querySelector('.dot')?.replaceWith(box);
  const hint = sel.hints.get(s.id);
  if (hint !== undefined && hint !== '') {
    let sub = b.querySelector<HTMLElement>('.sub');
    if (!sub) {
      sub = document.createElement('span');
      sub.className = 'sub';
      b.querySelector('.rt')?.append(sub);
      b.classList.add('tall');
    }
    sub.textContent = hint;
    sub.classList.add(on ? 'hint-close' : 'hint-keep');
  }
}

export function rowClick(s: Pickable, sel: SelectMode, hooks: SelectHooks): boolean {
  if (!sel.selecting) return false;
  if (sel.tickable(s)) {
    sel.toggle(s.id);
    hooks.render();
  }
  return true;
}

export function onRowsKey(e: KeyboardEvent, sel: SelectMode): void {
  if (!sel.selecting || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  const els = [...document.querySelectorAll<HTMLElement>('#rows .row')];
  const rows = els.map((r) => ({ id: r.dataset['id'] ?? '', tick: r.classList.contains('ticking') }));
  const now = document.activeElement instanceof HTMLElement ? (document.activeElement.dataset['id'] ?? null) : null;
  const next = nextRow(rows, now, e.key === 'ArrowDown' ? 1 : -1);
  const el = els[rows.findIndex((r) => r.id === next)];
  if (!el) return;
  e.preventDefault();
  el.focus();
}
