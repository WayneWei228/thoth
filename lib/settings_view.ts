import * as Agents from './agents/index.ts';
import { describe, summary, type AgentReport } from './agents/report.ts';
import { osLabel } from './join_requests.ts';
import { CLOUD } from './setup.ts';
import { setupPage, type Asking, type SetupPage } from './setup_page.ts';

export interface SetupDevice {
  name: string;
  os: string;
  self?: boolean;
  connected?: boolean;
  sessions?: number;
  revoked?: boolean;
}
export interface SetupCloudDevice {
  id: string;
  name: string;
  os: string;
  self?: boolean;
  sessions?: number;
  online?: boolean | null;
  agents?: AgentReport[];
}
export type RecoveryState = 'show' | 'ssh' | 'set' | 'none' | 'unknown';
export interface SetupCloud {
  up: boolean;
  error?: string;
  host?: string;
  approved?: SetupCloudDevice[];
  pending?: SetupCloudDevice[];
  recovery?: RecoveryState;
  recoveryCommand?: string;
  recoveryId?: string;
  url?: string;
  self?: { device?: string };
}
export interface SetupLike {
  devices?: SetupDevice[];
  brain?: string | null;
  cloud?: SetupCloud | null;
  local?: string;
  confirmBlock?: string;
  left?: Left | null;
  asking?: Asking | null;
  joinNotice?: string;
}

export interface Left {
  hub: string;
  at: number;
  why: 'left' | 'removed';
}

export type SectionId = 'appearance' | 'notifications' | 'computers' | 'brain' | 'thisComputer';
export const SECTIONS: { id: SectionId; title: string }[] = [
  { id: 'computers', title: 'Computers' },
  { id: 'brain', title: 'The brain' },
  { id: 'thisComputer', title: 'This computer' },
  { id: 'appearance', title: 'Appearance' },
  { id: 'notifications', title: 'Notifications' },
];

export interface Action {
  id: string;
  title: string;
  prominent?: boolean;
  confirm?: { title: string; text: string; button: string };
  ask?: { title: string; text: string; placeholder: string; button: string; secret?: { placeholder: string } };
}
export interface Computer {
  name: string;
  os: string;
  detail: string;
  on: boolean;
}
export interface Brain {
  title: string;
  detail: string;
  address?: string;
}
export interface Recovery {
  state: RecoveryState;
  title: string;
  detail: string;
  showsKey: boolean;
  command?: string;
  keyId?: string;
  actions: Action[];
}
export interface Speech {
  title: string;
  detail: string;
  actions: Action[];
}
export interface SettingsView {
  sections: { id: SectionId; title: string }[];
  computers: Computer[];
  computerActions: Action[];
  brain: Brain;
  brainActions: Action[];
  recovery: Recovery | null;
  local: string;
  approvals: string;
  agents: AgentLine[];
  agentsNote: string;
  speech: Speech | null;
  setup: SetupPage;
}

export interface AgentLine {
  title: string;
  detail: string;
  actions: Action[];
}

export interface SettingsExtra {
  agents?: readonly AgentReport[];
  computerAgents?: ReadonlyMap<string, readonly AgentReport[]>;
  now?: number;
  order?: readonly string[];
  speech?: { url: string } | null;
}

export { CLOUD };
const plural = (n: number, w: string): string => `${String(n)} ${w}${n === 1 ? '' : 's'}`;
const selfFirst = <T extends { self?: boolean }>(list: T[]): T[] => [
  ...list.filter((d) => d.self === true),
  ...list.filter((d) => d.self !== true),
];

export function computers(
  s: SetupLike,
  now: number = Date.now(),
  extraAgents?: ReadonlyMap<string, readonly AgentReport[]>,
): Computer[] {
  const c = s.cloud;
  if (s.brain === CLOUD && c) {
    const approved = selfFirst(c.approved ?? []).map((d) => {
      const me = d.self === true;
      const parts = [osLabel(d.os)];
      if (me) parts.push('this computer');
      else if (d.online === true) parts.push('online');
      else if (d.online === false) parts.push('offline');
      if (d.sessions !== undefined) parts.push(plural(d.sessions, 'session'));
      const agents = summary(d.agents ?? [], now);
      if (agents) parts.push(agents);
      return { name: d.name, os: d.os, detail: parts.join(' · '), on: me || d.online === true };
    });
    const pending = (c.pending ?? []).map((d) => ({
      name: d.name,
      os: d.os,
      detail: `${osLabel(d.os)} · asks to join (approve it in the sidebar)`,
      on: false,
    }));
    return [...approved, ...pending];
  }
  return selfFirst(s.devices ?? []).map((d) => {
    const me = d.self === true;
    const parts = [osLabel(d.os)];
    if (me) parts.push('this computer');
    else if (d.connected === true) parts.push('connected');
    else if (d.revoked === true) parts.push('disconnected');
    else parts.push('not connected');
    if (!me && d.connected === true && d.sessions !== undefined) parts.push(plural(d.sessions, 'session'));
    const agents = summary(extraAgents?.get(d.name) ?? [], now);
    if (agents) parts.push(agents);
    return { name: d.name, os: d.os, detail: parts.join(' · '), on: me || d.connected === true };
  });
}

export function brain(s: SetupLike): Brain {
  if (s.brain === CLOUD) {
    const host = s.cloud?.host ?? 'your server';
    const err = s.cloud && !s.cloud.up ? (s.cloud.error ?? '') : '';
    const address = setupPage(s).address;
    return {
      title: `Cloud brain at ${host}`,
      detail: err !== '' ? err : 'Always on; your computers connect to it from any network.',
      ...(address === '' ? {} : { address }),
    };
  }
  const b = s.brain ?? '';
  if (b === '' && s.left) {
    const host = s.left.hub;
    return {
      title: 'Not connected to a brain',
      detail:
        s.left.why === 'removed'
          ? `Another computer removed this computer from the cloud brain at ${host}. Its sessions here are kept; your other computers no longer see it. Join again to connect it.`
          : `This computer left the cloud brain at ${host}. Its sessions here are kept; your other computers no longer see it.`,
    };
  }
  if (b !== '') {
    const me = (s.devices ?? []).some((d) => d.name === b && d.self === true);
    return {
      title: me ? `${b} (this computer)` : b,
      detail: 'Collects the sessions of your computers. It must stay switched on.',
    };
  }
  return {
    title: 'No brain chosen',
    detail: 'Choose where your sessions are collected: your own cloud server, or one of your computers.',
  };
}

export function brainActions(s: SetupLike): Action[] {
  const b = s.brain ?? '';
  if (b === '' && s.left)
    return [
      {
        id: 'brain.join',
        title: 'Join a Brain…',
        prominent: true,
        ask: {
          title: `Join ${s.left.hub} again`,
          text: 'On one of your other computers choose Add Computer in All Devices, then paste its code (or the whole command) here.',
          placeholder: 'ABCD-EFGH-JK',
          button: 'Join',
        },
      },
    ];
  if (b === '') return [{ id: 'setup.open', title: 'Choose the brain…' }];
  const out: Action[] = [];
  if (b === CLOUD && setupPage(s).address !== '') out.push({ id: 'brain.copy', title: 'Copy Address' });
  out.push({ id: 'setup.open', title: 'Change the brain…' });
  if (b === CLOUD) {
    const host = s.cloud?.host ?? 'your server';
    const me = s.local !== undefined && s.local !== '' ? s.local : 'This computer';
    out.push({
      id: 'brain.leave',
      title: 'Leave This Brain…',
      confirm: {
        title: `Leave the cloud brain at ${host}?`,
        text: `${me} stops sending its sessions and leaves your other computers' sidebars at once. Its sessions already in the brain stay: All Devices then shows it as removed, where Delete deletes them too. You can join again any time.`,
        button: 'Leave',
      },
    });
  }
  return out;
}

export const REPLACE_TITLE = 'Replace the recovery key?';
export const REPLACE_TEXT =
  'A new key replaces the one you saved. Nothing is disconnected now: your computers stay connected. ' +
  'Only using a recovery key to join disconnects your other computers. The old key works until the brain keeps the new one.';

export function recovery(s: SetupLike): Recovery | null {
  const c = s.cloud;
  if (s.brain !== CLOUD || !c) return null;
  const keyId = c.recoveryId ?? '';
  switch (c.recovery) {
    case 'none':
      return {
        state: 'none',
        title: 'No recovery key',
        detail:
          'If every computer of yours is lost, a recovery key lets a new computer join your brain. It is made on this computer; the brain keeps only a fingerprint.',
        showsKey: false,
        actions: [{ id: 'recovery.make', title: 'Make a recovery key', prominent: true }],
      };
    case 'show':
      return {
        state: 'show',
        title: 'Save your recovery key',
        detail:
          'Write it down or put it in your password manager, not on this computer. It is shown only until you save it.',
        showsKey: true,
        keyId,
        actions: [
          { id: 'recovery.copy', title: 'Copy' },
          { id: 'recovery.saved', title: 'I saved it', prominent: true },
          { id: 'recovery.cancel', title: 'Cancel' },
        ],
      };
    case 'ssh':
      return {
        state: 'ssh',
        title: 'Save your recovery key on the server',
        detail:
          "Write the key down first. Then run this command on the server over SSH (it holds only the key's fingerprint) and choose I ran it.",
        showsKey: true,
        keyId,
        command: c.recoveryCommand ?? '',
        actions: [
          { id: 'recovery.copy', title: 'Copy key' },
          { id: 'recovery.copyCommand', title: 'Copy command' },
          { id: 'recovery.saved', title: 'I ran it', prominent: true },
          { id: 'recovery.cancel', title: 'Cancel' },
        ],
      };
    case 'set':
      return {
        state: 'set',
        title: 'Recovery key saved',
        detail: 'If every computer of yours is lost, it lets a new computer join your brain.',
        showsKey: false,
        actions: [
          {
            id: 'recovery.replace',
            title: 'Replace…',
            confirm: { title: REPLACE_TITLE, text: REPLACE_TEXT, button: 'Make a new key' },
          },
        ],
      };
    case 'unknown':
    case undefined:
      break;
  }
  return {
    state: 'unknown',
    title: 'Recovery key: unknown',
    detail: c.up
      ? 'The brain does not say whether it has a recovery key (an older brain).'
      : 'The brain does not answer now.',
    showsKey: false,
    actions: [],
  };
}

export function approvals(s: SetupLike): string {
  const block = s.confirmBlock ?? '';
  return block === '' ? 'Approvals are confirmed with Touch ID or your password.' : block;
}

export function settingsView(s: SetupLike, extra: SettingsExtra = {}): SettingsView {
  const now = extra.now ?? Date.now();
  return {
    sections: SECTIONS,
    computers: computers(s, now, extra.computerAgents),
    computerActions: [
      { id: 'computer.add', title: 'Add Computer', prominent: true },
    ],
    brain: brain(s),
    brainActions: brainActions(s),
    recovery: recovery(s),
    local: s.local ?? '',
    approvals: approvals(s),
    agents: agentLines(extra.agents ?? [], extra.order ?? [], now),
    agentsNote:
      'When the agent a request needs has reached its limit, Thoth starts the next one in this order (on this computer or another), with the first session as background.',
    speech: extra.speech === undefined || extra.speech === null ? null : speech(extra.speech.url),
    setup: setupPage(s),
  };
}

const speechAsk = (title: string, again = ''): NonNullable<Action['ask']> => ({
  title,
  text: `${again}The address of a server with the OpenAI speech routes (/v1/realtime and /v1/audio/transcriptions), and its access token. The token is kept in the Keychain of this Mac.`,
  placeholder: 'https://speech.example.com',
  button: 'Save',
  secret: { placeholder: 'Access token' },
});

export function speech(url: string): Speech {
  if (url === '')
    return {
      title: 'No speech server',
      detail:
        'With a speech server, dictation on this Mac is sent to it.',
      actions: [{ id: 'speech.set', title: 'Set a Speech Server…', ask: speechAsk('Set a speech server') }],
    };
  let host = url;
  try {
    host = new URL(url).host;
  } catch {}
  return {
    title: `Speech server at ${host}`,
    detail:
      'Dictation on this Mac is sent to it.',
    actions: [
      {
        id: 'speech.set',
        title: 'Change…',
        ask: speechAsk('Change the speech server', 'Type the address and the token again. '),
      },
      {
        id: 'speech.clear',
        title: 'Remove…',
        confirm: {
          title: `Remove the speech server at ${host}?`,
          text: 'Its address and token are removed from the Keychain of this Mac, and this Mac shows no microphone button.',
          button: 'Remove',
        },
      },
    ],
  };
}

function agentLines(reports: readonly AgentReport[], order: readonly string[], now: number): AgentLine[] {
  const rank = (id: string): number => (order.includes(id) ? order.indexOf(id) : order.length);
  const list = [...reports].sort((a, b) => rank(a.id) - rank(b.id));
  return list.map((r, i) => ({
    title: Agents.isAgent(r.id) ? Agents.provider(r.id).name : r.id,
    detail: describe(r, now),
    actions: [
      ...(i > 0 ? [{ id: `agent.up.${r.id}`, title: 'Move up' }] : []),
      ...(i < list.length - 1 ? [{ id: `agent.down.${r.id}`, title: 'Move down' }] : []),
    ],
  }));
}
