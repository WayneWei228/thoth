import fs from 'node:fs';
import tty from 'node:tty';

const MODES = ['1000', '1002', '1003', '1005', '1006', '1015', '1004'];
export const MOUSE_OFF = MODES.map((m) => `\u001b[?${m}l`).join('');

const PANE_TTY = /^\/dev\/(ttys\d+|pts\/\d+)$/;

export function mouseLeftOn(p: { running: boolean; mouse: string; tty: string }): boolean {
  return !p.running && p.mouse === '1' && PANE_TTY.test(p.tty);
}

export interface MouseState {
  ran: boolean;
  done: string;
}

export function mouseStep(
  states: Map<string, MouseState>,
  id: string,
  now: { running: boolean; stoppedPid: string; mouseOn: boolean },
): boolean {
  const st = states.get(id) ?? { ran: false, done: '' };
  states.set(id, st);
  if (now.running) {
    st.ran = true;
    st.done = '';
    return false;
  }
  const key = now.stoppedPid ? `stopped ${now.stoppedPid}` : st.ran ? 'exited' : '';
  if (!key || st.done === key) return false;
  st.done = key;
  return now.mouseOn;
}

export function writeTty(file: string, data: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
    if (!fs.fstatSync(fd).isCharacterDevice() || !tty.isatty(fd)) return false;
    fs.writeSync(fd, data);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}
