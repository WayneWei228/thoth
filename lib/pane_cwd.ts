const shq = (s: string): string => `'${s.replaceAll("'", String.raw`'\''`)}'`;
const isControl = (c: string): boolean => {
  const n = c.codePointAt(0) ?? 0;
  return n < 0x20 || n === 0x7f;
};

export function cdCommand(pane: string, folder: string, real: (p: string) => string | null): string | null {
  if (Array.from(folder).some(isControl)) return null;
  const want = real(folder);
  if (want === null) return null;
  return real(pane) === want ? null : `cd -- ${shq(folder)}`;
}
