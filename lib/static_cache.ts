import crypto from 'node:crypto';

export const etagOf = (data: Uint8Array): string =>
  `"${crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20)}"`;

export class Tags {
  private readonly known = new Map<string, { size: number; mtimeMs: number; etag: string }>();
  get(file: string, st: { size: number; mtimeMs: number }): string | undefined {
    const k = this.known.get(file);
    return k !== undefined && k.size === st.size && k.mtimeMs === st.mtimeMs ? k.etag : undefined;
  }
  put(file: string, st: { size: number; mtimeMs: number }, data: Uint8Array): string {
    const etag = etagOf(data);
    this.known.set(file, { size: st.size, mtimeMs: st.mtimeMs, etag });
    return etag;
  }
}

export function notModified(ifNoneMatch: string | string[] | undefined, etag: string): boolean {
  const h = Array.isArray(ifNoneMatch) ? ifNoneMatch.join(',') : (ifNoneMatch ?? '');
  if (h.trim() === '*') return true;
  return h
    .split(',')
    .map((t) => t.trim().replace(/^W\//, ''))
    .includes(etag);
}

export function before(
  o: {
    vendor: boolean;
    file: string;
    st: { size: number; mtimeMs: number } | null;
    ifNoneMatch: string | string[] | undefined;
  },
  tags: Tags,
): { status: 304; headers: Record<string, string> } | null {
  if (!o.vendor || o.st === null) return null;
  const known = tags.get(o.file, o.st);
  return known !== undefined && notModified(o.ifNoneMatch, known)
    ? { status: 304, headers: cacheHeaders(known) }
    : null;
}

export function after(
  o: {
    vendor: boolean;
    file: string;
    st: { size: number; mtimeMs: number } | null;
    ifNoneMatch: string | string[] | undefined;
  },
  data: Uint8Array,
  tags: Tags,
): { status: 200 | 304; headers: Record<string, string> } {
  const etag = o.vendor && o.st !== null ? tags.put(o.file, o.st, data) : null;
  if (etag !== null && notModified(o.ifNoneMatch, etag)) return { status: 304, headers: cacheHeaders(etag) };
  return { status: 200, headers: cacheHeaders(etag) };
}

export function cacheHeaders(etag: string | null): Record<string, string> {
  return etag === null ? { 'Cache-Control': 'no-store' } : { 'Cache-Control': 'no-cache', ETag: etag };
}
