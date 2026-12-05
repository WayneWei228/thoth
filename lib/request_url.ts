export function requestUrl(raw: string | undefined, base: string): URL | null {
  try {
    return new URL(raw ?? '/', base);
  } catch {
    return null;
  }
}

interface Answerable {
  headersSent: boolean;
  writeHead: (code: number, headers?: Record<string, string>) => unknown;
  end: (body: string) => unknown;
  destroy: () => unknown;
}

export function answerFailure(res: Answerable, code: 400 | 500): void {
  try {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: code === 400 ? 'Bad request' : 'Server error' }));
  } catch {
    try {
      res.destroy();
    } catch {}
  }
}
