export interface KeyModes {
  appCursor: boolean;
}

const NAMED: Record<string, string> = {
  Enter: '\r',
  Escape: '\u001B',
  Tab: '\t',
  BTab: '\u001B[Z',
  BSpace: '\u007F',
  Space: ' ',
  Home: '\u001B[H',
  End: '\u001B[F',
  IC: '\u001B[2~',
  DC: '\u001B[3~',
  PPage: '\u001B[5~',
  PageUp: '\u001B[5~',
  NPage: '\u001B[6~',
  PageDown: '\u001B[6~',
  F1: '\u001BOP',
  F2: '\u001BOQ',
  F3: '\u001BOR',
  F4: '\u001BOS',
};
const CURSOR: Record<string, string> = { Up: 'A', Down: 'B', Right: 'C', Left: 'D' };

export function keyBytes(word: string, modes: KeyModes): string {
  const named = NAMED[word];
  if (named !== undefined) return named;
  const cursor = CURSOR[word];
  if (cursor !== undefined) return (modes.appCursor ? '\u001BO' : '\u001B[') + cursor;
  const ctrl = /^(?:C-|\^)(.)$/.exec(word);
  if (ctrl?.[1] !== undefined) {
    const c = ctrl[1];
    if (c === '?') return '\u007F';
    if (c === ' ' || c === '@') return '\u0000';
    const code = c.toUpperCase().codePointAt(0) ?? 0;
    if (code >= 64 && code <= 95) return String.fromCodePoint(code - 64);
  }
  const meta = /^M-(.+)$/.exec(word);
  if (meta?.[1] !== undefined) return `\u001B${keyBytes(meta[1], modes)}`;
  return word;
}
