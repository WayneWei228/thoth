export const CYCLE_KEY = 'BTab';

export const PICKABLE_MODES = ['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions'] as const;
export type PickableMode = (typeof PICKABLE_MODES)[number];
export type ScreenMode = PickableMode | 'dontAsk';

const INDICATORS: readonly [RegExp, ScreenMode][] = [
  [/\bauto mode on\b/, 'auto'],
  [/\bmanual mode on\b/, 'default'],
  [/\baccept edits on\b/, 'acceptEdits'],
  [/\bplan mode on\b/, 'plan'],
  [/\bbypass permissions on\b/, 'bypassPermissions'],
  [/\bdon't ask on\b/, 'dontAsk'],
];

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const isPickableMode = (x: unknown): x is PickableMode =>
  typeof x === 'string' && (PICKABLE_MODES as readonly string[]).includes(x);

function tailLines(screen: string, count: number): string[] {
  return screen
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== '')
    .slice(-count);
}

export function modeOfScreen(screen: string): ScreenMode | null {
  const lines = tailLines(screen, 6).reverse();
  for (const line of lines) {
    for (const [re, mode] of INDICATORS) if (re.test(line)) return mode;
  }
  return lines.some((l) => /\? for shortcuts/.test(l)) ? 'default' : null;
}

export function effortOfScreen(screen: string): Effort | null {
  for (const line of tailLines(screen, 12).reverse()) {
    const m = /\b(low|medium|high|xhigh|max) · \/effort\b/.exec(line);
    if (m) return m[1] as Effort;
  }
  return null;
}

export interface ModeIo {
  read: () => Promise<string>;
  press: () => Promise<void>;
  wait: (ms: number) => Promise<void>;
}

export const MAX_PRESSES = 6;

export async function switchMode(target: PickableMode, io: ModeIo, settleMs = 250): Promise<ScreenMode | null> {
  let now = modeOfScreen(await io.read());
  for (let i = 0; i < MAX_PRESSES && now !== target; i++) {
    if (now === null) return null;
    await io.press();
    await io.wait(settleMs);
    now = modeOfScreen(await io.read());
  }
  return now;
}

export function refuseSwitch(state: string, canCommands: boolean): string | null {
  if (!canCommands) return 'Permission modes switch only in a Claude Code session';
  if (state === 'needs') return 'Answer the question first, then switch the mode';
  if (state !== 'idle' && state !== 'working') return 'Claude Code has not started in this window yet';
  return null;
}
