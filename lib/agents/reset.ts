const MONTHS: readonly string[] = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(Date.UTC(2000, i, 1)).toLowerCase(),
);

function offsetMin(zone: string, ms: number): number | null {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(new Date(ms));
  } catch {
    return null;
  }
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 'NaN');
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
  const off = Math.round((asUtc - Math.floor(ms / 60_000) * 60_000) / 60_000);
  return Number.isFinite(off) ? off : null;
}

function zoned(zone: string, y: number, mo: number, d: number, h: number, mi: number): number | null {
  const wall = Date.UTC(y, mo, d, h, mi);
  const off = offsetMin(zone, wall);
  if (off === null) return null;
  const off2 = offsetMin(zone, wall - off * 60_000);
  return off2 === null ? null : wall - off2 * 60_000;
}

const EPOCH = /\breset(?:s_at|sAt)\b["'\s:=]+(\d{10}(?:\d{3})?)(?:\.\d+)?\b/;
const MAX_TEXT = 4096;
const ISO = /\bresets?\s+(?:at\s+)?(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d))/i;
const WALL =
  /\bresets?\s+(?:([a-z]{3,9})\.?\s+(\d{1,2}),?\s+)?(?:at\s+)?(\d{1,2})(?::(\d\d))?(?:\s*([ap]m))?\s*\(([^()\s]+)\)/i;

export function resetAt(longText: string, nowMs: number): number | null {
  const text = longText.slice(0, MAX_TEXT);
  const epoch = EPOCH.exec(text)?.[1];
  if (epoch !== undefined) return epoch.length === 13 ? Math.floor(Number(epoch) / 1000) : Number(epoch);
  const iso = ISO.exec(text)?.[1];
  if (iso !== undefined) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  const m = WALL.exec(text);
  if (!m) return null;
  const [, monthName, dayText, hourText, minText, ampm, zone = ''] = m;
  let h = Number(hourText);
  const mi = Number(minText ?? 0);
  if (mi > 59) return null;
  if (ampm !== undefined) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  } else if (minText === undefined || h > 23) return null;
  const off = offsetMin(zone, nowMs);
  if (off === null) return null;
  const local = new Date(nowMs + off * 60_000);
  const y = local.getUTCFullYear();
  if (monthName !== undefined) {
    const mo = MONTHS.indexOf(monthName.slice(0, 3).toLowerCase());
    const d = Number(dayText);
    if (mo === -1 || d < 1 || d > 31) return null;
    let best: number | null = null;
    for (const year of [y - 1, y, y + 1]) {
      if (new Date(Date.UTC(year, mo, d)).getUTCMonth() !== mo) continue;
      const at = zoned(zone, year, mo, d, h, mi);
      if (at !== null && (best === null || Math.abs(at - nowMs) < Math.abs(best - nowMs))) best = at;
    }
    return best === null ? null : Math.floor(best / 1000);
  }
  const mo = local.getUTCMonth();
  const d = local.getUTCDate();
  let at = zoned(zone, y, mo, d, h, mi);
  if (at !== null && at <= nowMs) at = zoned(zone, y, mo, d + 1, h, mi);
  return at === null ? null : Math.floor(at / 1000);
}
