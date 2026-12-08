import { pairAddress } from './devices.ts';
import { CLOUD, joinLink } from './setup.ts';
import { HubError, cloudHub } from './thoth_setup.ts';

export interface Asking {
  hub: string;
  device: string;
  digits: string;
}
export interface PageInput {
  brain?: string | null;
  local?: string;
  cloud?: { host?: string; url?: string; up?: boolean; error?: string; self?: { device?: string } } | null;
  asking?: Asking | null;
  joinNotice?: string;
}
export type PageState = 'joined' | 'asking' | 'local' | 'none';
export interface SetupPage {
  state: PageState;
  address: string;
  device: string;
  digits: string;
  command: string;
  problem: string;
}

export const hubCommand = (address: string): string => `thoth setup --hub ${address}`;

export function setupPage(s: PageInput): SetupPage {
  const empty = { address: '', device: '', digits: '', command: '', problem: '' };
  const c = s.cloud;
  if (s.brain === CLOUD && c) {
    const address = c.url ?? (c.host !== undefined && c.host !== '' ? `https://${c.host}` : '');
    return {
      ...empty,
      state: 'joined',
      address,
      device: c.self?.device ?? s.local ?? '',
      command: address === '' ? '' : hubCommand(address),
      problem: c.up === false ? (c.error ?? '') : '',
    };
  }
  const a = s.asking;
  if (a) return { ...empty, state: 'asking', address: a.hub, device: a.device, digits: a.digits };
  const problem = s.joinNotice ?? '';
  if ((s.brain ?? '') !== '') return { ...empty, state: 'local', device: s.brain ?? '', problem };
  return { ...empty, state: 'none', problem };
}

export type JoinInput =
  { kind: 'link'; link: string; host: string } | { kind: 'address'; hub: string } | { error: string };

export const JOIN_HELP =
  'Paste the brain address (like https://brain.example.com), or the whole command from Add Computer on another computer.';

const CODE_SHAPE = /^[A-Za-z\d]{4}-?[A-Za-z\d]{4}-?[A-Za-z\d]{2}$/;
export const CODE_ONLY =
  'A code alone does not say which brain to join. Paste the whole command from Add Computer (it has the brain address).';

export const ON_A_COMPUTER =
  'Does your brain run on one of your computers? It adds the others from its side: in Thoth on that computer choose Add Computer, then run the command it shows in a terminal on this computer.';
export const pairHelp = (address: string): string =>
  `This command is for a terminal, not for this field. It is the Add Computer command of a brain that runs on the computer at ${address}. If that computer is yours, run the command in a terminal on this computer. This computer then sends its sessions to that brain, and you see them in Thoth on that computer.`;

export function joinInput(text: unknown, leftHub: string): JoinInput {
  const t = typeof text === 'string' ? text.trim() : '';
  if (t === '') return { error: JOIN_HELP };
  const link = joinLink(t, leftHub);
  if (link) return { kind: 'link', link: `ccbrain://${link.host}/#code=${link.code}`, host: link.host };
  const pair = pairAddress(t);
  if (pair !== null) return { error: pairHelp(pair) };
  if (/\s/.test(t)) return { error: JOIN_HELP };
  if (CODE_SHAPE.test(t)) return { error: CODE_ONLY };
  const raw = /^[a-z][a-z\d+.-]*:\/\//i.test(t) ? t : `https://${t}`;
  try {
    return { kind: 'address', hub: cloudHub(raw) };
  } catch (e) {
    if (e instanceof HubError && e.plainHttp)
      return { error: `A brain on a server has an address with https://, and this one has http://. ${ON_A_COMPUTER}` };
    return { error: `${(e as Error).message.replace(/^--hub: /, '')}. ${JOIN_HELP}` };
  }
}
