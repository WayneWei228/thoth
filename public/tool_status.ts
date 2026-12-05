export function toolStatus(status: string): { icon: string; label: string; cls: string } {
  if (status === 'running') return { icon: '●', label: 'Running', cls: 'running' };
  if (status === 'error') return { icon: '✕', label: 'Failed', cls: 'error' };
  return { icon: '✓', label: 'Done', cls: 'done' };
}

const words = (s: string): string => s.replaceAll(/[_-]+/g, ' ').trim();

export function toolName(name: string | undefined): string {
  if (name === undefined || name === '') return 'Tool';
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  if (!m) return name;
  const server = m[1] ?? '',
    tool = m[2] ?? '';
  const own = tool.startsWith(`${server}_`) ? tool.slice(server.length + 1) : tool;
  const w = words(own);
  if (w === '') return `${tool} (${words(server)})`;
  return `${w.charAt(0).toUpperCase()}${w.slice(1)} (${words(server)})`;
}
