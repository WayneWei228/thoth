import type { SessionChat, Turn } from './types.ts';

export function turnsOf(chat: SessionChat): Turn[] {
  return chat.items
    .map((it) => ({
      role: it.role,
      text:
        it.role === 'user'
          ? it.text
          : it.blocks
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join('\n'),
    }))
    .filter((t) => t.text.trim() !== '')
    .map((t) => ({ ...t, text: t.text.slice(0, 1500) }))
    .slice(-12);
}

export const hookSidFree = (hookSid: string, claimed: ReadonlySet<string>, isUuid: (s: string) => boolean): string =>
  isUuid(hookSid) && !claimed.has(hookSid) ? hookSid : '';
