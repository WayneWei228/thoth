export function tabStops(paths: string[], selected: string): number[] {
  const k = Math.max(0, paths.indexOf(selected));
  return paths.map((_, i) => (i === k ? 0 : -1));
}

export const STATUS_WORD = {
  added: 'Added',
  deleted: 'Deleted',
  modified: 'Modified',
  renamed: 'Renamed',
  copied: 'Copied',
  typechange: 'Type changed',
} as const;

export function listSummary(shown: number, total: number | undefined): string {
  if (total !== undefined && total > shown)
    return `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} files`;
  return `${shown.toLocaleString('en-US')} file${shown === 1 ? '' : 's'}`;
}
