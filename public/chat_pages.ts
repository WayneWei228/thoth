export function joinPages<T extends { id: string }>(older: T[], prev: T[], next: T[]): T[] {
  if (older.length === 0) return [];
  const first = next[0]?.id;
  const k = prev.findIndex((x) => x.id === first);
  if (k < 0) return prev.length === 0 || next.length === 0 ? older : [];
  return [...older, ...prev.slice(0, k)];
}

export function withEarlierPage<T extends { id: string }>(page: T[], older: T[], asked: T[], now: T[]): T[] {
  if (older.length > 0) return [...page, ...older];
  const k = asked.findIndex((x) => x.id === now[0]?.id);
  return [...page, ...(k > 0 ? asked.slice(0, k) : [])];
}
