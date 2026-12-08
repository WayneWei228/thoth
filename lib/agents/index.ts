import { agy } from './agy.ts';
import { claude } from './claude.ts';
import { codex } from './codex.ts';
import { omp } from './omp.ts';
import { opencode } from './opencode.ts';
import { UUID_SID } from '../sid.ts';
import type { AgentProvider } from './types.ts';

const PROVIDERS: AgentProvider[] = [claude, codex, omp, agy, opencode];

export const providers = (): readonly AgentProvider[] => PROVIDERS;
export const defaultProvider = (): AgentProvider => PROVIDERS[0] ?? claude;
export const isAgent = (id: unknown): id is string => typeof id === 'string' && PROVIDERS.some((p) => p.id === id);
export const provider = (id: unknown): AgentProvider => PROVIDERS.find((p) => p.id === id) ?? defaultProvider();
export const agentId = (id: unknown): string => provider(id).id;
export const validSid = (p: AgentProvider, sid: string): boolean => (p.isSid ? p.isSid(sid) : UUID_SID.test(sid));
export const validChoice = (id: unknown): boolean => id === undefined || id === null || id === '' || isAgent(id);

export const hasConversation = (p: AgentProvider, sid: string, folder: string): boolean =>
  (p.sessionFile(sid, folder) ?? '') !== '' || p.conversationStarted?.(sid) === true;

export function registerForTest(p: AgentProvider): () => void {
  if (isAgent(p.id)) throw new Error(`agent ${p.id} is registered already`);
  PROVIDERS.push(p);
  return () => {
    const i = PROVIDERS.indexOf(p);
    if (i !== -1) PROVIDERS.splice(i, 1);
  };
}

export type { AgentProvider } from './types.ts';
