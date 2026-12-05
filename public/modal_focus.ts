export function trapNext(ids: string[], active: string, shift: boolean): string | null {
  const first = ids[0] ?? null,
    last = ids.at(-1) ?? null;
  if (!ids.includes(active)) return shift ? last : first;
  if (shift && active === first) return last;
  if (!shift && active === last) return first;
  return null;
}

export function focusBackTo<T extends { isConnected: boolean }>(opener: T | null, find: () => T | null): T | null {
  if (opener === null) return null;
  return opener.isConnected ? opener : find();
}
