import { RecentPages } from './chat.ts';
import type { ChatRevisions } from './chat.ts';
import * as Media from './media.ts';

type PhoneView = ReturnType<typeof Media.phoneView>;
type OlderPage = Pick<PhoneView, 'media' | 'named'>;

const pageBytes = (v: OlderPage): number => [...v.media.values()].reduce((n, m) => n + m.b64.length, 0);

export class OlderPages {
  private readonly pages = new RecentPages<OlderPage>({
    perSession: 20,
    sessions: 20,
    maxBytes: 32 << 20,
    size: pageBytes,
    trim: (v, max) => {
      const kept: [string, Media.Media][] = [];
      let bytes = 0;
      for (const [id, m] of [...v.media].reverse()) {
        if (bytes + m.b64.length > max) break;
        kept.unshift([id, m]);
        bytes += m.b64.length;
      }
      return { media: new Map(kept), named: v.named };
    },
  });

  add(
    sid: string,
    before: string,
    page: { items: Parameters<typeof Media.phoneView>[0]; more: boolean },
    rules: Parameters<typeof Media.phoneView>[1],
  ): { sid: string; items: PhoneView['items']; more: boolean; cursor: string } {
    const view = Media.phoneView(page.items, rules);
    this.pages.add(sid, before, { media: view.media, named: view.named });
    return {
      sid,
      items: view.items,
      more: page.more,
      cursor: typeof view.items[0]?.['id'] === 'string' ? view.items[0]['id'] : '',
    };
  }

  media(sid: string, live: Map<string, Media.Media>, id: string): Media.Media | undefined {
    return live.get(id) ?? this.pages.find(sid, (v) => v.media.get(id));
  }

  named(sid: string, live: Set<string>): Set<string> {
    return new Set([...live, ...this.pages.of(sid).flatMap((v) => [...v.named])]);
  }
}

export const PAGE_BYTES = 200 * 1024;

export function windowBefore<T extends { id: string }>(
  window: readonly T[],
  before: string,
  count: number,
  windowMore: boolean,
): { items: T[]; more: boolean } | null {
  const at = window.findIndex((it) => it.id === before);
  if (at < 0) return null;
  if (at < count && windowMore) return null;
  const start = Math.max(0, at - count);
  return { items: window.slice(start, at), more: start > 0 || windowMore };
}

export function pagedQuery(q: URLSearchParams): { limit?: number; from?: string } {
  const limit = pageLimit(q.get('limit'));
  const from = q.get('from');
  return { ...(limit === undefined ? {} : { limit }), ...(from !== null && from !== '' ? { from } : {}) };
}

export function pageLimit(raw: string | null): number | undefined {
  if (raw === null || !/^\d{1,3}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= 1 && n <= 300 ? n : undefined;
}

export function newestPage<T>(items: readonly T[], limit: number, maxBytes: number): T[] {
  const out: T[] = [];
  let bytes = 0;
  for (let i = items.length - 1; i >= 0 && out.length < limit; i--) {
    const it = items[i] as T;
    const size = Buffer.byteLength(JSON.stringify(it));
    if (out.length > 0 && bytes + size > maxBytes) break;
    out.push(it);
    bytes += size;
  }
  return out.reverse();
}

export function phoneChatAnswer<T extends { id: string }>(
  c: { sid: string; mtime: number; more?: boolean },
  items: T[],
  revs: ChatRevisions<T>,
  rev: string | null,
  pending: unknown[],
  page: { limit?: number; maxBytes?: number; from?: string } = {},
): Record<string, unknown> {
  let changed = rev === null ? null : revs.since(rev);
  const more = c.more === true;
  const from = page.from;
  const start = from === undefined ? -1 : items.findIndex((it) => it.id === from);
  if (changed && from !== undefined && start < 0 && rev !== null) {
    const seq = Number(rev.split('.')[1]);
    const firstRev = revs.revs.get(items[0]?.id ?? '')?.rev ?? 0;
    if (firstRev > seq) changed = null;
  }
  if (changed) {
    const held = start < 0 ? null : new Set(items.slice(start).map((it) => it.id));
    const kept = held === null ? changed : changed.filter((it) => held.has(it.id));
    return {
      sid: c.sid,
      mtime: c.mtime,
      rev: revs.token,
      delta: true,
      first: from ?? items[0]?.id ?? '',
      items: kept,
      pending,
      more: more || start > 0,
    };
  }
  if (page.limit === undefined) return { sid: c.sid, mtime: c.mtime, rev: revs.token, items, pending, more };
  const shown = start >= 0 ? items.slice(start) : newestPage(items, page.limit, page.maxBytes ?? PAGE_BYTES);
  return {
    sid: c.sid,
    mtime: c.mtime,
    rev: revs.token,
    items: shown,
    pending,
    more: more || shown.length < items.length,
    cursor: shown[0]?.id ?? '',
  };
}
