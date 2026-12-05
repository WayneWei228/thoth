export const stamp = (line: string, at: Date = new Date()): string => `${at.toISOString()} ${line}`;

interface Target {
  log: (...a: unknown[]) => void;
  error: (...a: unknown[]) => void;
}
const STAMPED = Symbol.for('thoth.logTime');

export function stampConsole(target: Target = console, now: () => Date = () => new Date()): void {
  const t = target as Target & { [STAMPED]?: boolean };
  if (t[STAMPED] === true) return;
  t[STAMPED] = true;
  for (const k of ['log', 'error'] as const) {
    const orig = t[k].bind(t);
    t[k] = (...a: unknown[]): void => {
      if (typeof a[0] === 'string') orig(stamp(a[0], now()), ...a.slice(1));
      else orig(now().toISOString(), ...a);
    };
  }
}
