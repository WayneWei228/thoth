import { instance } from '../lib/instance.ts';
import * as Perf from '../lib/perf.ts';

const port = instance().port;
try {
  const r = await fetch(`http://127.0.0.1:${String(port)}/api/perf`, { signal: AbortSignal.timeout(5000) });
  const v = (await r.json()) as Perf.PerfView;
  console.log(process.argv.includes('--json') ? JSON.stringify(v, null, 2) : Perf.perfText(v).join('\n'));
} catch (e) {
  console.log(
    `thoth perf: the server on port ${String(port)} does not answer (${e instanceof Error ? e.message : String(e)})`,
  );
  process.exit(1);
}
