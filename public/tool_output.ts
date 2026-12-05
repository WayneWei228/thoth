export const PREVIEW_LINES = 20;

export function preview(result: string, total?: number): { text: string; more: string } {
  const lines = result.split('\n');
  const all = Math.max(total ?? 0, lines.length);
  const label = `Show all (${all.toLocaleString('en-US')} ${all === 1 ? 'line' : 'lines'})`;
  if (lines.length > PREVIEW_LINES) return { text: lines.slice(0, PREVIEW_LINES).join('\n'), more: label };
  return { text: result, more: total === undefined ? '' : label };
}
