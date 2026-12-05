import process from 'node:process';

export function hookUrl(event: string, port: string): string {
  if (!/^[A-Za-z]+$/.test(event) || !/^\d{1,5}$/.test(port)) return '';
  return `http://127.0.0.1:${port}/api/hook?event=${event}`;
}

async function readStdin(limitMs: number): Promise<string | null> {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    let data = '';
    const timer = setTimeout(() => {
      resolve(null);
    }, limitMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d: string) => {
      data += d;
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      resolve(data);
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

async function main(): Promise<void> {
  const url = hookUrl(process.argv[2] ?? '', process.argv[3] ?? '');
  if (!url) return;
  const body = await readStdin(1000);
  if (body === null) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pane': process.env['TMUX_PANE'] ?? '' },
      body,
      signal: AbortSignal.timeout(1000),
    });
  } catch {}
}

if (import.meta.main) {
  void main().finally(() => {
    process.exit(0);
  });
}
