import { isAgent, provider } from './index.ts';
import { normalOrder } from './order.ts';
import type { AgentReport } from './report.ts';
import { usable } from './report.ts';

export interface LocalDevice {
  device: string;
  reports: AgentReport[];
}
export interface OtherDevice {
  device: string;
  online: boolean;
  helper: boolean;
  reports: AgentReport[];
}
export interface ChoiceInput {
  wanted: string;
  explicit: boolean;
  order: readonly string[];
  now: number;
  local: LocalDevice;
  others: OtherDevice[];
}
export type Choice =
  | { ok: true; agent: string; device: string; switched: boolean; reason: string }
  | { ok: false; error: string; alternative?: { agent: string; device: string } };

const nameOf = (id: string): string => (isAgent(id) ? provider(id).name : id);

const isSpent = (r: AgentReport, now: number): boolean =>
  r.quota?.status === 'exhausted' && (r.quota.resets_at === null || r.quota.resets_at * 1000 > now);

function exhaustedAccounts(input: ChoiceInput, agent: string): Map<string, number | null> {
  const out = new Map<string, number | null>();
  const online = input.others.filter((o) => o.online && o.device !== input.local.device);
  for (const reports of [input.local.reports, ...online.map((o) => o.reports)])
    for (const r of reports) {
      if (r.id !== agent || r.account === '' || !isSpent(r, input.now) || r.quota === undefined) continue;
      const known = out.get(r.account) ?? null;
      const at = r.quota.resets_at;
      out.set(r.account, at !== null && (known === null || at > known) ? at : known);
    }
  return out;
}

const isCandidate = (
  r: AgentReport | undefined,
  spent: Map<string, number | null>,
  now: number,
  own: boolean,
): r is AgentReport =>
  r !== undefined &&
  usable(r) &&
  !isSpent(r, now) &&
  !(r.account !== '' && spent.has(r.account) && !(own && r.quota?.status === 'available'));

function resetsIn(at: number | null, now: number): string {
  if (at === null) return '';
  const ms = at * 1000 - now;
  if (ms <= 0) return '';
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return ` (resets in ${String(min)} min)`;
  const h = Math.round(min / 60);
  return h < 48 ? ` (resets in ${String(h)} h)` : ` (resets in ${String(Math.round(h / 24))} d)`;
}

function whyNot(input: ChoiceInput, agent: string): string {
  const name = nameOf(agent);
  const r = input.local.reports.find((x) => x.id === agent);
  if (r === undefined || !r.installed) return `${name} is not installed on this computer`;
  if (r.logged_in === false) return `${name} is signed out on this computer`;
  const spent = exhaustedAccounts(input, agent);
  const at = isSpent(r, input.now) ? (r.quota?.resets_at ?? null) : (spent.get(r.account) ?? null);
  return `${name} reached its limit${resetsIn(at, input.now)}`;
}

const onlineHelpers = (input: ChoiceInput): OtherDevice[] =>
  input.others.filter((o) => o.online && o.helper && o.device !== input.local.device);

function elsewhere(input: ChoiceInput, agent: string): { device: string; another: boolean } | null {
  const spent = exhaustedAccounts(input, agent);
  for (const o of onlineHelpers(input)) {
    const r = o.reports.find((x) => x.id === agent);
    const mine = input.local.reports.find((x) => x.id === agent)?.account ?? '';
    if (isCandidate(r, spent, input.now, false))
      return { device: o.device, another: r.account !== '' && mine !== '' && r.account !== mine };
  }
  return null;
}

const here = (input: ChoiceInput, agent: string): boolean =>
  isCandidate(
    input.local.reports.find((x) => x.id === agent),
    exhaustedAccounts(input, agent),
    input.now,
    true,
  );

const ok = (input: ChoiceInput, agent: string, device: string, reason: string): Choice => ({
  ok: true,
  agent,
  device,
  switched: agent !== input.wanted || device !== '',
  reason,
});

export function chooseAgent(input: ChoiceInput): Choice {
  const { wanted } = input;
  if (!isAgent(wanted)) return { ok: false, error: 'That agent is not known.' };
  input = { ...input, order: normalOrder(input.order) };
  if (here(input, wanted)) return ok(input, wanted, '', `${nameOf(wanted)} on this computer.`);
  const why = whyNot(input, wanted);
  const same = elsewhere(input, wanted);
  if (same)
    return ok(
      input,
      wanted,
      same.device,
      `${why}, so ${nameOf(wanted)} on ${same.device}${same.another ? ' (another account)' : ''}.`,
    );
  if (input.explicit) {
    const alt = chooseAgent({ ...input, explicit: false });
    const limit = usable(input.local.reports.find((x) => x.id === wanted));
    const error = `${why}, and no other computer can run it${limit ? ' with another account' : ''}.`;
    if (!alt.ok) return { ok: false, error };
    const where = alt.device || 'this computer';
    return {
      ok: false,
      error: `${error} ${nameOf(alt.agent)} on ${where} can start it.`,
      alternative: { agent: alt.agent, device: alt.device },
    };
  }
  for (const agent of input.order) {
    if (agent === wanted) continue;
    if (here(input, agent)) return ok(input, agent, '', `${why}, so ${nameOf(agent)} on this computer.`);
    const there = elsewhere(input, agent);
    if (there) return ok(input, agent, there.device, `${why}, so ${nameOf(agent)} on ${there.device}.`);
  }
  const all = [wanted, ...input.order.filter((a) => a !== wanted)].map((a) => whyNot(input, a));
  return { ok: false, error: `No agent can start a session: ${all.join('; ')}.` };
}
