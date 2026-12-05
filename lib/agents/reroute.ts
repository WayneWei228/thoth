import * as Agents from './index.ts';
import type { Choice } from './failover.ts';

export interface Decision {
  action?: string | undefined;
  target?: string | undefined;
  folder?: string | undefined;
  name?: string | undefined;
  context_from?: string[] | undefined;
  reason?: string | undefined;
}
export interface SessionRef {
  id: string;
  name: string;
  folder: string;
}
export type Reroute =
  { ok: false; error: string } | { ok: true; decision: Decision; agent: string; device: string; switched: boolean };

export function reroute(
  d: Decision,
  choice: Choice | null,
  wanted: { agent: string; device: string },
  sendTo: SessionRef | undefined,
  fallbackFolder: (folder: string) => string,
): Reroute {
  if (choice === null || (choice.ok && !choice.switched)) return { ok: true, decision: d, ...wanted, switched: false };
  if (!choice.ok) return { ok: false, error: choice.error };
  const out: Decision = { ...d, reason: `${choice.reason} ${d.reason ?? ''}`.trim() };
  if (sendTo && d.action === 'send') {
    out.action = 'new';
    out.folder = fallbackFolder(sendTo.folder);
    out.name = `${sendTo.name} ${Agents.provider(choice.agent).short}`.slice(0, 30);
    out.context_from = [sendTo.id, ...(d.context_from ?? []).filter((x) => x !== sendTo.id)];
    delete out.target;
  }
  return { ok: true, decision: out, agent: choice.agent, device: choice.device, switched: true };
}

export function failoverAsk(i: {
  action: string;
  sendTo: { agent: string; remote: boolean } | undefined;
  newAgent: string;
  chosenAgent: string;
  routerAgent: string;
  defaultAgent: string;
}): { wanted: string; explicit: boolean } | null {
  if (i.action === 'handoff') return null;
  if (i.sendTo) return i.sendTo.remote ? null : { wanted: i.sendTo.agent, explicit: false };
  const explicit =
    i.chosenAgent !== '' || (i.routerAgent !== '' && i.routerAgent !== i.defaultAgent && i.routerAgent === i.newAgent);
  return { wanted: i.newAgent, explicit };
}
