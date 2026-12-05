export function findMatches(text: string, query: string): number[] {
  if (query.trim() === '') return [];
  const re = new RegExp(query.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`), 'giu');
  return [...text.matchAll(re)].map((m) => m.index);
}

export function nextIndex(current: number, total: number, dir: 1 | -1): number {
  if (total === 0) return -1;
  if (current < 0) return dir === 1 ? 0 : total - 1;
  return (current + dir + total) % total;
}

export function countLabel(current: number, total: number): string {
  return total === 0 ? 'No matches' : `${String(current + 1)} of ${String(total)}`;
}
