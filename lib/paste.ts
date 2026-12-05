import * as Commands from './commands.ts';

export const PASTE_OVER = 512;
export const MAX_CLEAR_KEYS = 40;

export function inputMethod(text: string, pasteOver: number): 'paste' | 'type' {
  if (Commands.parse(text) !== null) return 'type';
  if (/[\r\n]/.test(text)) return 'paste';
  return Buffer.byteLength(text, 'utf8') > pasteOver ? 'paste' : 'type';
}

export function forTyping(text: string): string {
  return text.replaceAll(/[\r\n]+/g, ' ');
}

const PLACEHOLDER = /^\[Pasted (?:text #\d+(?: \+(\d+) lines?)?|Content (\d+) chars)\]/;

export function stillInBox(box: string, text: string, pastedCount: 'newlines' | 'lines' = 'newlines'): boolean {
  const ph = PLACEHOLDER.exec(box);
  if (ph) {
    const pasted = forPaste(text);
    if (!pasted.includes('\n')) return Buffer.byteLength(text, 'utf8') > PASTE_OVER;
    const lines = ph[1] === undefined ? null : Number(ph[1]);
    const chars = ph[2] === undefined ? null : Number(ph[2]);
    if (lines !== null) return lines === pasted.split('\n').length - (pastedCount === 'lines' ? 0 : 1);
    if (chars !== null)
      return chars === pasted.length || chars === pasted.replaceAll(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '_').length;
    return false;
  }
  const flat = (s: string): string => s.replaceAll(/\s+/g, ' ').trim();
  const b = flat(box);
  const t = flat(text);
  return t.startsWith(b.slice(0, 20)) || b.includes(t.slice(0, 20));
}

export function forPaste(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replaceAll(/\r\n?/g, '\n').replaceAll(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

export function unwrapPastes(text: string): string {
  const OPEN = '<pasted_content id="';
  let out = '';
  let from = 0;
  for (;;) {
    const at = text.indexOf(OPEN, from);
    if (at < 0) break;
    const idEnd = text.indexOf('">\n', at + OPEN.length);
    const id = idEnd < 0 ? '' : text.slice(at + OPEN.length, idEnd);
    if (!id || id.includes('"') || id.includes('\n')) break;
    const close = `\n</pasted_content id="${id}">`;
    const end = text.indexOf(close, idEnd + 3);
    if (end < 0) break;
    out += text.slice(from, at) + text.slice(idEnd + 3, end);
    from = end + close.length;
  }
  return out + text.slice(from);
}

export interface ClearIo {
  box: () => Promise<string>;
  press: () => Promise<void>;
  wait: (ms: number) => Promise<void>;
}

export async function clearBox(io: ClearIo, untilEmpty: boolean, maxKeys: number = MAX_CLEAR_KEYS): Promise<number> {
  await io.press();
  let pressed = 1;
  while (untilEmpty && pressed < maxKeys) {
    await io.wait(60);
    if (!(await io.box())) break;
    await io.press();
    pressed++;
  }
  return pressed;
}
