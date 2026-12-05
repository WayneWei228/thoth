import fs from 'node:fs';
import path from 'node:path';

import { connectError, readJson, type ConnectError, type DeviceConf } from './devices.ts';
import { writeSecret } from './setup.ts';

export interface Reply {
  status: number;
  json: unknown;
}
export interface JoinWorld {
  home: string;
  post: (url: string, body: object) => Promise<Reply>;
  get: (url: string, token: string) => Promise<Reply>;
  agentFile?: string;
}
export interface Me {
  name: string;
  os?: string | undefined;
  host: string;
  machine?: string | undefined;
}

const field = (j: unknown, k: string): string => {
  const v = j !== null && typeof j === 'object' ? (j as Record<string, unknown>)[k] : undefined;
  return typeof v === 'string' ? v : '';
};
export const replyError = (r: Reply): string => field(r.json, 'error') || String(r.status);

export async function redeemCode(
  w: JoinWorld,
  hub: string,
  code: string,
  me: Me,
): Promise<{ device: string } | { status: number; error: string }> {
  const machine = me.machine ?? '';
  const r = await w.post(`${hub}/api/join`, {
    name: me.name,
    os: me.os,
    host: me.host,
    code,
    ...(machine === '' ? {} : { machine }),
  });
  const token = field(r.json, 'token');
  if (r.status !== 200 || !token) return { status: r.status, error: replyError(r) };
  const device = field(r.json, 'device') || me.name;
  fs.rmSync(path.join(w.home, 'cloud-device-collector-state.json'), { force: true });
  writeSecret(path.join(w.home, 'cloud-device.json'), {
    hub,
    device,
    token,
    mode: 'cloud',
    ...(machine === '' ? {} : { machine }),
  });
  return { device };
}

export const TOKEN_REFUSED = 'missing or wrong token';
export async function tokenRefused(w: JoinWorld, conf: DeviceConf): Promise<boolean> {
  try {
    const r = await w.get(`${conf.hub ?? ''}/api/devices`, conf.token ?? '');
    return r.status === 401 && field(r.json, 'error') === TOKEN_REFUSED;
  } catch {
    return false;
  }
}

export async function joinWithLink(
  w: JoinWorld,
  link: { host: string; url: string; code: string },
  current: DeviceConf | null,
  me: Me,
): Promise<ConnectError | null> {
  if (current && !(await tokenRefused(w, current))) {
    let host = '';
    try {
      host = new URL(current.hub ?? '').host;
    } catch {}
    return host === link.host ? null : connectError('elsewhere', current.hub ?? '');
  }
  const agent = current && w.agentFile !== undefined ? (readJson(w.agentFile) as DeviceConf | null) : null;
  if (agent?.token !== undefined && agent.token === current?.token && w.agentFile !== undefined)
    fs.rmSync(w.agentFile, { force: true });
  const r = await redeemCode(w, link.url, link.code, me);
  if ('device' in r) return null;
  if (r.status === 403) return connectError('refused', link.host);
  if (r.status === 400) return { kind: 'typo', title: 'The brain could not read the code', error: r.error };
  return { kind: 'join', error: `This computer could not join the cloud brain (${r.error}).` };
}
