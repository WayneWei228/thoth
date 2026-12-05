import { parentPort } from 'node:worker_threads';

import { diffView, fileColors } from './diff_view.ts';

interface Job {
  job: 'diff' | 'colors';
  oldText: string;
  newText: string;
  lang: string;
}
parentPort?.postMessage({ ready: true });
parentPort?.on('message', (m: Job) => {
  const work =
    m.job === 'diff'
      ? Promise.resolve().then(() => diffView(m.oldText, m.newText))
      : fileColors(m.oldText, m.newText, m.lang);
  work.then(
    (result) => parentPort?.postMessage({ result }),
    (error: unknown) => parentPort?.postMessage({ error: String(error) }),
  );
});
