export function folderOrder<T extends { id: string; activity?: number }>(items: T[], rank: (s: T) => number): T[] {
  return items.toSorted(
    (a, b) => rank(a) - rank(b) || (b.activity ?? 0) - (a.activity ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export function toastMs(text: string): number {
  return Math.min(10_000, Math.max(3000, 3000 + Math.ceil((text.length - 40) / 15) * 1000));
}

export const firstUse = (loaded: boolean, sessions: number, requests: number): boolean =>
  loaded && sessions === 0 && requests === 0;
