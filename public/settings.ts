import type { PeerInfo } from './helper_update.js';

const canUpdate = (p: PeerInfo): boolean => p.update === 'needed' || p.update === 'failed';

export interface SettingsAction {
  id: string;
  title: string;
  prominent?: boolean;
  confirm?: { title: string; text: string; button: string };
  ask?: { title: string; text: string; placeholder: string; button: string };
}
export interface SettingsView {
  sections: { id: string; title: string }[];
  computers: { name: string; os: string; detail: string; on: boolean }[];
  computerActions: SettingsAction[];
  brain: { title: string; detail: string; address?: string };
  brainActions: SettingsAction[];
  recovery: {
    state: string;
    title: string;
    detail: string;
    showsKey: boolean;
    command?: string;
    keyId?: string;
    actions: SettingsAction[];
  } | null;
  local: string;
  approvals: string;
  agents?: { title: string; detail: string; actions?: SettingsAction[] }[];
  agentsNote?: string;
}
export interface SettingsContext {
  key: string;
  peers: PeerInfo[];
  updateAll: number;
  localPage: boolean;
  notices: string;
}

export const pageIds = ['settings', 'setup'] as const;

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (t: string): string => t.replaceAll(/[&<>"']/g, (c) => ESC[c] ?? c);

const button = (a: SettingsAction): string =>
  `<button type="button" class="btn${a.prominent === true ? ' primary' : ''}" data-act="${esc(a.id)}" data-testid="settings.${esc(a.id)}">${esc(a.title)}</button>`;
const buttons = (list: SettingsAction[]): string =>
  list.length === 0 ? '' : `<div class="set-acts">${list.map((a) => button(a)).join('')}</div>`;

function section(id: string, title: string, sub: string, body: string): string {
  return `<section class="set-sec"><h2 class="set-h" data-testid="settings.section.${id}">${esc(title)}</h2>
    <p class="page-sub">${esc(sub)}</p>${body}</section>`;
}
const line = (title: string, detail: string, id: string): string =>
  `<div class="set-t" data-testid="${id}">${esc(title)}</div><div class="set-d" data-testid="${id}.detail">${esc(detail)}</div>`;

function noticesText(p: string): { text: string; allow: boolean } {
  if (p === 'granted') return { text: 'This browser shows Thoth’s notifications.', allow: false };
  if (p === 'denied')
    return {
      text: 'This browser blocks Thoth’s notifications. Allow them in the browser’s site settings.',
      allow: false,
    };
  if (p === 'default') return { text: 'This browser asks before it shows Thoth’s notifications.', allow: true };
  return { text: 'This browser cannot show notifications.', allow: false };
}

export function sectionsHtml(v: SettingsView, c: SettingsContext): string {
  const parts: Record<string, string> = {};
  const rows = v.computers
    .map(
      (m) =>
        `<div class="set-row"><span class="set-dot${m.on ? ' on' : ''}" aria-label="${m.on ? 'Online' : 'Offline'}"></span><b>${esc(m.name)}</b><span class="set-d" data-testid="settings.computer.${esc(m.name)}">${esc(m.detail)}</span></div>`,
    )
    .join('');
  const updates = c.peers
    .filter((p) => canUpdate(p) || p.update === 'updating')
    .map((p) =>
      p.update === 'updating'
        ? `<div class="set-row"><span class="set-d" data-testid="settings.updating.${esc(p.device)}">${esc(p.device)}: ${esc(p.progress ?? 'updating…')}</span></div>`
        : `<div class="set-row"><span class="set-d">${esc(p.device)} runs an older Thoth${p.online ? '' : ' (offline: it updates when it is back)'}.</span><button type="button" class="btn" data-update="${esc(p.device)}" data-testid="settings.update.${esc(p.device)}">${p.update === 'failed' ? 'Retry Update' : `Update ${esc(p.device)}`}</button></div>`,
    )
    .join('');
  const all =
    c.updateAll > 0
      ? `<div class="set-row"><button type="button" class="btn" data-update-all="1" data-testid="settings.updateAll">Update All (${String(c.updateAll)})</button></div>`
      : '';
  const computerActions = v.computerActions;
  parts['computers'] = section(
    'computers',
    'Computers',
    'The computers that send their sessions to your brain.',
    `<div class="set-card" data-testid="settings.computers">${rows === '' ? '<div class="set-d">No computer is connected yet.</div>' : rows}</div>${updates}${all}${buttons(computerActions)}`,
  );

  let recovery = '';
  const r = v.recovery;
  if (r && !c.localPage) {
    recovery = `<div class="set-card" data-testid="settings.recoveryCard">${line(r.title, r.detail, 'settings.recovery')}<div class="set-d" data-testid="settings.recovery.remote">To make or save the recovery key, open Settings in Thoth on ${esc(v.local === '' ? 'the computer that runs this panel' : v.local)}.</div></div>`;
  } else if (r) {
    const key = r.showsKey
      ? `<code class="set-key" data-testid="settings.recovery.key">${esc(c.key === '' ? '…' : c.key)}</code>`
      : '';
    const cmd =
      r.command !== undefined && r.command !== ''
        ? `<code class="set-key" data-testid="settings.recovery.command">${esc(r.command)}</code>`
        : '';
    recovery = `<div class="set-card" data-testid="settings.recoveryCard">${line(r.title, r.detail, 'settings.recovery')}${key}${cmd}${buttons(r.actions)}</div>`;
  }
  parts['brain'] = section(
    'brain',
    'The brain',
    'Where the sessions of all your computers are collected.',
    `<div class="set-card">${line(v.brain.title, v.brain.detail, 'settings.brain')}${buttons(v.brainActions)}</div>${recovery}`,
  );
  parts['thisComputer'] = section(
    'thisComputer',
    'This computer',
    'How your decisions are confirmed on this computer, and its coding agents.',
    `<div class="set-card">${line(v.local === '' ? 'This computer' : v.local, v.approvals, 'settings.local')}</div>` +
      ((v.agents ?? []).length
        ? `<div class="set-card" data-testid="settings.agents">${
            v.agentsNote === undefined || v.agentsNote === ''
              ? ''
              : `<div class="set-d" data-testid="settings.agents.note">${esc(v.agentsNote)}</div>`
          }${(v.agents ?? [])
            .map((a, i) => line(a.title, a.detail, `settings.agent.${String(i)}`) + buttons(a.actions ?? []))
            .join('')}</div>`
        : ''),
  );
  parts['appearance'] = section(
    'appearance',
    'Appearance',
    'How Thoth looks. It changes at once; your sessions keep running.',
    `<div class="looks">
      <button class="look-card" type="button" data-look="original" data-testid="settings.look.original"><span class="look-t">Original</span><span class="look-d">System colours. Follows light and dark mode.</span></button>
      <button class="look-card" type="button" data-look="website" data-testid="settings.look.website"><span class="look-t">Website</span><span class="look-d">Ink on paper, like the Thoth website. Light only.</span></button>
    </div>`,
  );
  const n = noticesText(c.notices);
  parts['notifications'] = section(
    'notifications',
    'Notifications',
    'Thoth tells you when a session needs you or is done.',
    `<div class="set-row"><span class="set-d" data-testid="settings.notices.status">${esc(n.text)}</span>${
      n.allow
        ? '<button type="button" class="btn" data-act="notices.allow" data-testid="settings.notices.allow">Allow Notifications</button>'
        : ''
    }</div>`,
  );
  return v.sections.map((s) => parts[s.id] ?? '').join('');
}
