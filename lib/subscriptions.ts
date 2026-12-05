import { execFile, type ExecFileOptions } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { instance } from './instance.ts';
import { descendants, procTable } from './procs.ts';
import { pyArgs } from './python.ts';

const bridge = fileURLToPath(new URL('../brain/subscriptions.py', import.meta.url));

export function execSubscription(
  args: string[],
  options: ExecFileOptions & { timeout: number },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
): void {
  const { signal, ...rest } = options;
  const child = execFile(
    ...pyArgs(['-I', bridge, '--', ...args]),
    {
      ...rest,
      encoding: 'utf8',
      env: {
        ...process.env,
        ...options.env,
        THOTH_AI_TIMEOUT: String(Math.max(1, options.timeout / 1000 - 1)),
        CC_PANEL_HOME: options.env?.['CC_PANEL_HOME'] ?? instance().home,
      },
    },
    (error, stdout, stderr) => {
      signal?.removeEventListener('abort', stop);
      callback(error, stdout, stderr);
    },
  );
  function stop(): void {
    const pid = child.pid;
    if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    void procTable({ fresh: true }).then((rows) => {
      const under = descendants(pid, rows);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      for (const p of under) {
        try {
          process.kill(p, 'SIGTERM');
        } catch {}
      }
    });
  }
  if (signal === undefined) return;
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
}
