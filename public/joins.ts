export interface JoinRequest {
  id: string;
  name: string;
  os: string;
  host?: string;
  title: string;
  system: string;
  digits?: string;
  detail?: string;
  notice?: string;
}

export const CONFIRM = 'Approve only if this computer shows the same digits.';

export const HEADER = 'Wants to join';

const segmenter = new Intl.Segmenter();
function prefix(s: string, n: number): string {
  let out = '';
  let i = 0;
  for (const { segment } of segmenter.segment(s)) {
    if (i++ >= n) break;
    out += segment;
  }
  return out;
}

export const joinNotice = (j: JoinRequest): { title: string; body: string } => ({
  title: prefix(j.title, 80),
  body: prefix(j.notice ?? j.system, 200),
});

export const approveTip = (name: string): string => `Let ${name} send its sessions to your brain`;
export const ignoreTip = (name: string): string =>
  `Do not let ${name} join (you can Unignore it in Settings > Change the brain…)`;

export const joinsKey = (list: JoinRequest[]): string =>
  JSON.stringify(list.map((r) => [r.id, r.name, r.os, r.digits ?? '']));

const ICON =
  '<svg class="ji" viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><rect x="2" y="3" width="16" height="10.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 13.5v3M6.5 16.8h7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

export function joinRowHtml(r: JoinRequest, esc: (s: string) => string): string {
  const n = esc(r.name);
  return (
    `<span class="jh">${ICON}<span class="nm">${n}</span></span>` +
    `<span class="sub">${esc(r.detail ?? r.system)}</span>` +
    (r.digits !== undefined && r.digits !== ''
      ? `<span class="jd" data-testid="join.digits.${n}">${esc(r.digits)}</span><span class="jc">${CONFIRM}</span>`
      : '') +
    `<span class="jb"><button class="btn small primary" data-guarded title="${esc(approveTip(r.name))}" data-testid="join.approve.${n}">Approve</button>` +
    `<button class="btn small" title="${esc(ignoreTip(r.name))}" data-testid="join.ignore.${n}">Ignore</button></span>`
  );
}

export interface JoinDeps {
  esc: (s: string) => string;
  header: (t: string) => HTMLElement;
  api: (name: string, body: Record<string, unknown>) => Promise<unknown>;
  toast: (t: string) => void;
}

export function joinRequests(
  box: HTMLElement,
  d: JoinDeps,
): { show: (list: JoinRequest[]) => void; notice: (j: JoinRequest) => void } {
  let key: string | null = null;
  const deciding = new Set<string>();

  function row(r: JoinRequest): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'join';
    el.dataset['testid'] = `join.${r.name}`;
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', r.title);
    el.title = r.title;
    el.innerHTML = joinRowHtml(r, d.esc);
    const [ok, no] = el.querySelectorAll('button');
    if (ok === undefined || no === undefined) return el;
    const set = (busy: boolean): void => {
      ok.disabled = no.disabled = busy;
    };
    const decide = (decision: 'approve' | 'ignore') => (): void => {
      set(true);
      deciding.add(r.id);
      d.api('setupCloudDevice', { id: r.id, decision, digits: r.digits ?? '' }).then(
        () => {
          d.toast(decision === 'approve' ? `${r.name} can join now` : `${r.name} is ignored`);
        },
        () => {
          deciding.delete(r.id);
          set(false);
        },
      );
    };
    ok.addEventListener('click', decide('approve'));
    no.addEventListener('click', decide('ignore'));
    set(deciding.has(r.id));
    return el;
  }

  function show(list: JoinRequest[]): void {
    const k = joinsKey(list);
    if (k === key) return;
    key = k;
    for (const id of deciding) if (!list.some((r) => r.id === id)) deciding.delete(id);
    box.innerHTML = '';
    if (list.length === 0) return;
    box.append(d.header(HEADER));
    for (const r of list) box.append(row(r));
  }

  function notice(j: JoinRequest): void {
    if (!('Notification' in globalThis)) return;
    if (Notification.permission === 'default') {
      void Notification.requestPermission()
        .then((p) => {
          if (p === 'granted') post(j);
        })
        .catch(() => undefined);
      return;
    }
    if (Notification.permission === 'granted') post(j);
  }
  function post(j: JoinRequest): void {
    const { title, body } = joinNotice(j);
    try {
      const n = new Notification(title, { body, tag: `join-${j.id}` });
      n.addEventListener('click', () => {
        globalThis.focus();
        n.close();
      });
    } catch {}
  }

  return { show, notice };
}
