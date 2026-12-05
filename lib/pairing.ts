import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as DeviceName from './device_name.ts';
import * as Firewall from './firewall.ts';
import * as Relay from './relay_client.ts';
import * as Remote from './remote.ts';
import { ne } from './truthy.ts';

export const NO_NETWORK = 'Remote access is on, but this Mac has no private network address now.';
export const NO_NETWORK_FIX = 'Connect this Mac to your Wi-Fi (the same network as the phone)';

export const FIREWALL_BLOCKED =
  'The macOS firewall blocks connections to Thoth, so your other devices cannot reach this Mac on Wi-Fi.';
export const FIREWALL_RELAY = 'It can still connect through the relay.';

const flagPath = (home: string): string => path.join(home, 'remote-enabled');

export function turnOn(home: string): void {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(flagPath(home), '');
}

export function turnOff(home: string): void {
  try {
    fs.unlinkSync(flagPath(home));
  } catch {}
}

export function addresses(
  ifaces: Remote.Interfaces | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { lan: string[]; tailscale: string[] } {
  const testHost = env['CC_PANEL_REMOTE_TEST_HOST'],
    testLanHost = env['CC_PANEL_REMOTE_TEST_LAN_HOST'];
  if (ne(testHost) || ne(testLanHost))
    return { lan: ne(testLanHost) ? [testLanHost] : [], tailscale: ne(testHost) ? [testHost] : [] };
  return { lan: Remote.lanAddresses(ifaces), tailscale: Remote.tailscaleAddresses(ifaces) };
}

export interface WaysOptions {
  ifaces?: Remote.Interfaces;
  env?: NodeJS.ProcessEnv;
}

export interface Ways {
  hosts: string[];
  lan: string[];
  tailscale: string[];
  relay: Relay.PairingInfo | null;
}

export function ways(home: string, { ifaces = os.networkInterfaces(), env = process.env }: WaysOptions = {}): Ways {
  const { lan, tailscale } = addresses(ifaces, env);
  return { hosts: [...lan, ...tailscale], lan, tailscale, relay: Relay.pairingInfo(home) };
}

export interface PairingOptions extends WaysOptions {
  port: number;
  rotate?: boolean;
  newCert?: boolean;
  name?: string;
}

export interface Pairing extends Ways {
  port: number;
  name: string;
  reachable: boolean;
  token: string;
  pin: string;
  link: string;
}

export function pairing(
  home: string,
  {
    port,
    rotate = false,
    newCert = false,
    ifaces = os.networkInterfaces(),
    env = process.env,
    name: given,
  }: PairingOptions,
): Pairing {
  turnOn(home);
  try {
    Relay.ensureDefault(home, env);
  } catch {}
  const { hosts, lan, tailscale, relay } = ways(home, { ifaces, env });
  const name = given ?? DeviceName.nameAt(home, env);
  const base = { hosts, lan, tailscale, port, relay, name };
  if (hosts.length === 0 && !relay) return { ...base, reachable: false, token: '', pin: '', link: '' };
  const token = Remote.loadToken(home, rotate);
  const { pin } = Remote.loadCert(home, newCert);
  return {
    ...base,
    reachable: true,
    token,
    pin,
    link: Remote.pairingLink({ hosts, port, pin, token, relay, name }),
  };
}

export interface FirewallView {
  state: 'blocked' | 'allowed' | 'unknown';
  relay: boolean;
  message?: string;
  fix?: string;
}

export function firewallView(
  blocked: boolean | null | undefined,
  { hosts = [], relay = null, node = process.execPath }: { hosts?: string[]; relay?: unknown; node?: string } = {},
): FirewallView {
  let state: FirewallView['state'] = 'unknown';
  if (blocked === true) state = 'blocked';
  else if (blocked === false) state = 'allowed';
  const hasRelay = Boolean(relay);
  if (state !== 'blocked' || hosts.length === 0) return { state, relay: hasRelay };
  return {
    state,
    relay: hasRelay,
    message: hasRelay ? `${FIREWALL_BLOCKED} ${FIREWALL_RELAY}` : FIREWALL_BLOCKED,
    fix: `sudo ${Firewall.TOOL} --add '${node}' && sudo ${Firewall.TOOL} --unblockapp '${node}'`,
  };
}
