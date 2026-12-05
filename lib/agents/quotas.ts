import path from 'node:path';

import { helperCooldowns, type LimitHit } from './limits.ts';
import { QuotaStore, type ProbeReading } from './quota.ts';
import type { AgentReport, QuotaReport } from './report.ts';
import type { AgentProvider, QuotaIo } from './types.ts';

export const PROBE_EVERY_MS = 5 * 60_000;
export const STATUS_LINE_EVERY_MS = 60_000;
export const FAILURE_PROBE_GAP_MS = 60_000;

export class AgentQuotas {
  private readonly store: QuotaStore;
  private readonly home: string;
  private readonly io: QuotaIo;
  private readonly now: () => number;
  private readonly probedAt = new Map<string, number>();
  private readonly lineAt = new Map<string, { at: number; key: string }>();
  private running: Promise<void> | null = null;
  private readonly failureProbes = new Map<string, Promise<void>>();
  private readonly turnStart = new Map<string, number>();

  constructor(home: string, io: QuotaIo, now: () => number = Date.now) {
    this.home = home;
    this.io = io;
    this.now = now;
    this.store = new QuotaStore(home, now());
  }

  report(id: string): QuotaReport {
    return this.store.report(id, this.now());
  }

  refresh(list: readonly AgentProvider[], reports: readonly AgentReport[]): Promise<void> {
    this.running ??= (async () => {
      this.store.mergeCooldowns(helperCooldowns(path.join(this.home, 'subscriptions.sqlite')), this.now());
      for (const p of list) {
        const probe = p.probeQuota;
        const r = reports.find((x) => x.id === p.id);
        if (!probe || r?.installed !== true || r.logged_in === false) continue;
        if (this.now() - (this.probedAt.get(p.id) ?? 0) < PROBE_EVERY_MS) continue;
        await this.probe(p, probe);
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async probe(p: AgentProvider, probe: NonNullable<AgentProvider['probeQuota']>): Promise<void> {
    this.probedAt.set(p.id, this.now());
    const reading = await probe(this.io).catch((): ProbeReading => ({
      status: 'unknown',
      remaining_percent: null,
      resets_at: null,
    }));
    if (reading.status !== 'unknown') this.store.recordProbe(p.id, reading, this.now());
  }

  probeAfterFailure(p: AgentProvider): Promise<void> {
    const running = this.failureProbes.get(p.id);
    if (running) return running;
    const probe = p.probeAfterFailure === true ? p.probeQuota : undefined;
    if (!probe || this.now() - (this.probedAt.get(p.id) ?? 0) < FAILURE_PROBE_GAP_MS) return Promise.resolve();
    const next = this.probe(p, probe)
      .catch(() => undefined)
      .finally(() => {
        this.failureProbes.delete(p.id);
      });
    this.failureProbes.set(p.id, next);
    return next;
  }

  event(p: AgentProvider, event: string, payload: unknown): boolean {
    if (event === 'StatusLine') {
      this.statusLine(p, payload);
      return true;
    }
    this.hook(p, event, payload);
    return false;
  }

  hook(p: AgentProvider, event: string, payload: unknown): void {
    const now = this.now();
    if (event === 'UserPromptSubmit') this.turnStart.set(p.id, now);
    const hit: LimitHit | null = p.limitFromHook?.(event, payload, now) ?? null;
    if (hit) this.store.recordLimit(p.id, hit, now);
    else if (event === 'StopFailure') void this.probeAfterFailure(p);
    else if (event === 'Stop') {
      this.store.recordOk(p.id, now, this.turnStart.get(p.id));
      if (this.store.report(p.id, now).status === 'unknown') this.lineAt.delete(p.id);
    }
  }

  statusLine(p: AgentProvider, input: unknown): void {
    const now = this.now();
    const reading = p.statusLineQuota?.(input, now) ?? null;
    if (!reading || reading.status === 'unknown') return;
    const key = `${reading.status}:${String(reading.resets_at)}`;
    const last = this.lineAt.get(p.id);
    if (last && last.key === key && now - last.at < STATUS_LINE_EVERY_MS) return;
    this.lineAt.set(p.id, { at: now, key });
    this.store.recordProbe(p.id, reading, now, 'statusline');
  }
}
