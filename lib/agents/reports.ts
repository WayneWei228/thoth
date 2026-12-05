import { DetectCache } from './detect.ts';
import { toReport, type AgentReport, type QuotaReport } from './report.ts';
import type { AgentProvider, Detection } from './types.ts';

export class AgentReports {
  private readonly cache: DetectCache;
  private readonly list: () => readonly AgentProvider[];
  private readonly accepted = new Map<string, boolean>();
  private running: Promise<void> | null = null;
  private readonly quota: ((id: string) => QuotaReport) | null;

  constructor(
    list: () => readonly AgentProvider[],
    cache: DetectCache = new DetectCache(),
    quota: ((id: string) => QuotaReport) | null = null,
  ) {
    this.list = list;
    this.cache = cache;
    this.quota = quota;
  }

  refresh(): Promise<void> {
    this.running ??= (async () => {
      for (const p of this.list()) {
        await this.cache.get(p);
        const ok = await p.availabilityAsync().catch(() => ({ available: false }));
        this.accepted.set(p.id, ok.available);
      }
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  now(): AgentReport[] {
    void this.refresh();
    return this.list().flatMap((p) => {
      const d = this.cache.peek(p);
      return d ? [this.gated(p, d)] : [];
    });
  }

  async get(): Promise<AgentReport[]> {
    if (this.list().some((p) => this.cache.peek(p) === null || !this.accepted.has(p.id))) await this.refresh();
    return this.now();
  }

  detection(p: AgentProvider): Detection | null {
    void this.refresh();
    return this.cache.peek(p);
  }

  private gated(p: AgentProvider, d: Detection): AgentReport {
    const q = this.quota?.(p.id);
    return toReport(p.id, this.accepted.get(p.id) === true ? d : { ...d, installed: false }, q);
  }
}
