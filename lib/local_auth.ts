import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PENDING_MS = 2 * 60_000;
export const RESULT_MS = 2 * 60_000;
export const MAX_PENDING = 20;

export const HEADLESS_TEXT = 'Do this on a computer with Touch ID or a password';
export const NO_APP_TEXT = 'Open Thoth and try again';
export const HELLO_TEXT = 'Set up Windows Hello (a PIN) on this computer first';
export const HELLO_CHECKING_TEXT = 'Thoth is checking Windows Hello on this computer. Try again in a moment';
export const PROMPT_HELLO = 'windows-hello';

export interface Guard {
  label: string;
  headlessOk?: boolean;
}

const text = (v: unknown): string =>
  typeof v === 'string'
    ? v
        .replaceAll(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '')
        .trim()
        .slice(0, 120)
    : '';
const q = (s: string): string => (s ? `“${s}”` : 'a computer');
export function linkHost(link: unknown): string {
  const m = /^(?:ccbrain|https?):\/\/([^/?#\s]+)/i.exec(text(link));
  return m?.[1] ?? '';
}

export function guardOf(name: string, args: Record<string, unknown>, who = ''): Guard | null {
  switch (name) {
    case 'setupCloudDevice': {
      const d = text(args['decision']);
      const w = q(text(who));
      const digits = text(args['digits']).replaceAll(/\D/g, '');
      if (d === 'approve')
        return {
          label: `approve ${w} joining your brain${digits ? ` (it shows ${digits.slice(0, 3)} ${digits.slice(3)})` : ''}`,
        };
      if (d === 'revoke') return { label: `disconnect ${w} from your brain` };
      return null;
    }
    case 'setupCloudCode':
    case 'deviceAdd':
    case 'deviceReconnect':
    case 'setupPair':
      return { label: `make a one-time code to add ${q(text(args['name']) || text(args['device']))}` };
    case 'deviceRemove':
      return args['keep'] === true
        ? { label: `remove ${q(text(args['name']))} from your brain (its sessions stay)` }
        : { label: `remove ${q(text(args['name']))} and delete its data from your brain` };
    case 'setupRevoke':
      return { label: `disconnect ${q(text(args['device']))}` };
    case 'setupCreateBrain':
      return { label: `create your cloud brain at ${q(text(args['address']) || '?')}` };
    case 'setupCloudConnect':
      return { label: `join the cloud brain at ${q(linkHost(args['link']) || '?')}`, headlessOk: true };
    default:
      return null;
  }
}

export function cancelCode<
  D extends {
    name: string;
    self?: boolean;
    tokenHash?: string;
    connected?: boolean;
    joinedAt?: number;
    revoked?: boolean;
  },
>(devices: readonly D[], name: unknown): D[] | string {
  const d = devices.find((x) => x.name === name && x.self !== true);
  if (!d) return 'No such computer';
  if ((d.tokenHash ?? '') !== '' || d.connected === true || d.joinedAt !== undefined || d.revoked === true)
    return `“${d.name}” has joined before: remove it from All Devices (that asks for your confirmation)`;
  return devices.filter((x) => x !== d);
}

export function devicesGuard(
  old: readonly { name: string; self?: boolean; tokenHash?: string; pair?: unknown }[],
  list: unknown,
): Guard | null {
  const keep = new Set(
    (Array.isArray(list) ? (list as unknown[]) : []).map((d) =>
      typeof d === 'object' && d !== null ? text((d as { name?: unknown }).name).toLowerCase() : '',
    ),
  );
  const dropped = old
    .filter((d) => d.self !== true && ((d.tokenHash ?? '') !== '' || d.pair !== undefined) && !keep.has(d.name))
    .map((d) => q(text(d.name)));
  return dropped.length > 0 ? { label: `disconnect ${dropped.join(', ')}` } : null;
}

export interface Pending {
  id: string;
  name: string;
  args: Record<string, unknown>;
  label: string;
  from: 'app' | 'api';
  token: string;
  created: number;
  expires: number;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';
  result?: unknown;
  error?: string;
  status?: number;
}

export interface PendingView {
  id: string;
  action: string;
  label: string;
  from: Pending['from'];
  expires: number;
}

export const view = (p: Pending): PendingView => ({
  id: p.id,
  action: p.name,
  label: p.label,
  from: p.from,
  expires: p.expires,
});

export const CALLS = new Set(['localAuthConfirm', 'localAuthCancel', 'localAuthStatus', 'localAuthPrompt']);

export class Confirmations {
  private items = new Map<string, Pending>();

  private sweep(now: number): void {
    for (const [id, p] of this.items) {
      const end = p.state === 'waiting' ? p.expires : p.expires + RESULT_MS;
      if (now > end) this.items.delete(id);
    }
  }

  create(name: string, args: Record<string, unknown>, label: string, from: Pending['from'], now: number): Pending {
    this.sweep(now);
    const waiting = [...this.items.values()].filter((p) => p.state === 'waiting' && p.from === from);
    if (waiting.length >= MAX_PENDING) throw new Error('Too many confirmations are waiting in Thoth');
    const p: Pending = {
      id: crypto.randomBytes(16).toString('hex'),
      name,
      args,
      label,
      from,
      token: crypto.randomBytes(16).toString('hex'),
      created: now,
      expires: now + PENDING_MS,
      state: 'waiting',
    };
    this.items.set(p.id, p);
    return p;
  }

  waiting(now: number): PendingView[] {
    this.sweep(now);
    return [...this.items.values()].filter((p) => p.state === 'waiting').map((p) => view(p));
  }

  get(id: string, now: number): Pending | null {
    this.sweep(now);
    return this.items.get(id) ?? null;
  }

  take(id: string, now: number): Pending | null {
    const p = this.get(id, now);
    if (p?.state !== 'waiting' || now > p.expires) return null;
    p.state = 'running';
    return p;
  }

  finish(p: Pending, ok: boolean, result: unknown, error = '', status = 200): void {
    p.state = ok ? 'done' : 'failed';
    p.result = result;
    p.error = error;
    p.status = status;
  }

  cancel(id: string, now: number): boolean {
    const p = this.get(id, now);
    if (p?.state !== 'waiting') return false;
    p.state = 'cancelled';
    return true;
  }

  status(
    id: string,
    token: string,
    now: number,
  ): { state: string; result?: unknown; error?: string | undefined; status?: number | undefined } {
    const p = this.get(id, now);
    if (!p) return { state: 'gone' };
    if (p.state === 'waiting' && now > p.expires) return { state: 'gone' };
    if (!safeEqual(token, p.token)) return { state: p.state };
    return { state: p.state, result: p.result, error: p.error, status: p.status };
  }
}

const safeEqual = (a: string, b: string): boolean =>
  a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const tokenOk = (p: Pending, token: string): boolean => token !== '' && safeEqual(token, p.token);

export interface Reply {
  status: number;
  json: object;
}
type Run = (p: Pending) => Promise<unknown>;

export async function confirm(
  c: Confirmations,
  key: string,
  id: string,
  signature: string,
  run: Run,
  now: number,
): Promise<Reply> {
  const gone: Reply = { status: 410, json: { error: 'This confirmation is no longer waiting. Try again' } };
  const waiting = c.get(id, now);
  if (waiting?.state !== 'waiting' || now > waiting.expires) return gone;
  if (!verify(key, signedText(id, waiting.name), signature))
    return { status: 403, json: { error: "The confirmation is not signed with this computer's Thoth key" } };
  const p = c.take(id, now);
  if (!p) return gone;
  try {
    const result: unknown = (await run(p)) ?? {};
    c.finish(p, true, result);
    return { status: 200, json: typeof result === 'object' && result !== null ? result : {} };
  } catch (e) {
    const status = e instanceof Error && 'status' in e && typeof e.status === 'number' ? e.status : 400;
    const json = { error: e instanceof Error ? e.message : String(e), ...problemOf(e) };
    c.finish(p, false, json, json.error, status);
    return { status, json };
  }
}
const problemOf = (e: unknown): { problem?: unknown } => {
  const extra = e instanceof Error && 'extra' in e ? e.extra : undefined;
  return extra === undefined || extra === null ? {} : { problem: extra };
};

export const signedText = (id: string, name: string): string => `thoth-local-auth\n${id}\n${name}`;

const keyFile = (home: string): string => path.join(home, 'local-auth.json');

export function loadKey(home: string): string {
  try {
    const j = JSON.parse(fs.readFileSync(keyFile(home), 'utf8')) as { publicKey?: unknown };
    return typeof j.publicKey === 'string' && validKey(j.publicKey) ? j.publicKey : '';
  } catch {
    return '';
  }
}

export function validKey(key: string): boolean {
  if (key.length > 800 || !/^[A-Za-z\d+/]+=*$/.test(key)) return false;
  try {
    const k = crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
    if (k.asymmetricKeyType === 'rsa') {
      const bits = k.asymmetricKeyDetails?.modulusLength ?? 0;
      return bits >= 2048 && bits <= 4096;
    }
    return k.asymmetricKeyType === 'ec' && k.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  } catch {
    return false;
  }
}

export function verify(key: string, message: string, signature: string): boolean {
  if (!key || !signature || signature.length > 700 || !validKey(key)) return false;
  try {
    const k = crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
    return crypto.verify('sha256', Buffer.from(message), k, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

export const adopt = (home: string, held: string, platform = 'darwin'): string =>
  platform === 'win32' ? '' : held || loadKey(home);

export const signedConfirmBlock = (platform: string): string =>
  platform === 'win32' ? 'On Windows, confirm with Windows Hello in Thoth' : '';

export const keyId = (key: string): string =>
  key ? crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 16) : '';

export const canConfirm = (platform: string, key: string, hello: boolean | null = false): boolean =>
  platform === 'darwin' ? key !== '' : platform === 'win32' && hello === true;

export const blockText = (platform: string, key: string, hello: boolean | null = false): string => {
  if (canConfirm(platform, key, hello)) return '';
  if (platform === 'darwin') return 'Open Thoth (the app) on this Mac first';
  if (platform !== 'win32') return HEADLESS_TEXT;
  return hello === null ? HELLO_CHECKING_TEXT : HELLO_TEXT;
};

export type Decision = { run: true } | { refuse: string; status: number } | { pending: true };

export function decide(g: Guard, block: string, appOpen: boolean): Decision {
  if (block === HELLO_CHECKING_TEXT) return { refuse: block, status: 409 };
  if (block) return g.headlessOk === true ? { run: true } : { refuse: block, status: 403 };
  if (!appOpen) return { refuse: NO_APP_TEXT, status: 409 };
  return { pending: true };
}

export function hold(
  c: Confirmations,
  name: string,
  args: Record<string, unknown>,
  g: Guard,
  at: { block: string; appOpen: boolean; from: Pending['from']; now: number; prompt?: string },
): (Reply & { held?: Pending }) | null {
  const d = decide(g, at.block, at.appOpen);
  if ('run' in d) return null;
  if ('refuse' in d) return { status: d.status, json: { error: d.refuse, confirm: 'refused' } };
  let p: Pending;
  try {
    p = c.create(name, args, g.label, at.from, at.now);
  } catch (e) {
    if (at.from === 'app') return hold(c, name, args, g, { ...at, from: 'api' });
    return { status: 429, json: { error: e instanceof Error ? e.message : String(e) } };
  }
  const hello = at.prompt === PROMPT_HELLO;
  return {
    status: 202,
    json: {
      error: `This needs your confirmation in Thoth (${hello ? 'Windows Hello' : 'Touch ID or your password'}): ${g.label}`,
      pending: { ...view(p), token: p.token, ...(hello ? { prompt: PROMPT_HELLO } : {}) },
    },
    held: p,
  };
}
