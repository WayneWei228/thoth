const PERM_ID: Record<string, string> = { accessibility: 'accessibility', 'screen recording': 'screen_recording' };
const SCREENCAPTURE = /^(screencapture: )?could not create image from (display|window)\.?$/i;
const AD_TEXT = /^agent-desktop needs (Accessibility|Screen Recording) permission\b/i;
const AD_MESSAGE = /^(Accessibility|Screen Recording) permission not granted$/i;

const permId = (name: string | undefined): string => PERM_ID[(name ?? '').toLowerCase()] ?? '';

interface AgentDesktopJson {
  ok?: unknown;
  error?: { code?: unknown; message?: unknown } | null;
}

function agentDesktopJson(line: string): string {
  if (!line.startsWith('{')) return '';
  let j: AgentDesktopJson | null;
  try {
    j = JSON.parse(line) as AgentDesktopJson | null;
  } catch {
    return '';
  }
  const e = j?.ok === false ? j.error : null;
  const m = e && e.code === 'PERM_DENIED' && typeof e.message === 'string' ? AD_MESSAGE.exec(e.message) : null;
  return m ? permId(m[1]) : '';
}

export interface HookPayload {
  error?: unknown;
  tool_response?: unknown;
  tool_name?: unknown;
  tool_input?: { command?: unknown } | null;
  [key: string]: unknown;
}

export function resultText(payload: HookPayload = {}): string {
  const parts: string[] = [];
  if (typeof payload.error === 'string') parts.push(payload.error);
  const r = payload.tool_response;
  if (typeof r === 'string') parts.push(r);
  else if (typeof r === 'object' && r !== null) {
    const rec = r as Record<string, unknown>;
    for (const k of ['stderr', 'stdout', 'error', 'content']) {
      const v = rec[k];
      if (typeof v === 'string') parts.push(v);
    }
  }
  return parts.join('\n').slice(0, 20_000);
}

export function wanted(event: string, payload: HookPayload = {}): string[] {
  if (event !== 'PostToolUse' && event !== 'PostToolUseFailure') return [];
  if (payload.tool_name !== 'Bash') return [];
  const command = payload.tool_input?.command;
  const cmd = typeof command === 'string' ? command : '';
  const capture = /\bscreencapture\b/.test(cmd),
    ad = /\bagent-desktop\b/.test(cmd);
  if (!capture && !ad) return [];
  const out = new Set<string>();
  for (const raw of resultText(payload).split('\n')) {
    const line = raw.trim();
    if (capture && SCREENCAPTURE.test(line)) out.add('screen_recording');
    if (!ad) continue;
    const m = AD_TEXT.exec(line);
    if (m) out.add(permId(m[1]));
    const id = agentDesktopJson(line);
    if (id) out.add(id);
  }
  return [...out];
}

export function shouldAsk(
  asked: Map<string, number>,
  id: string,
  now: number = Date.now(),
  cooldownMs: number = 30 * 60 * 1000,
): boolean {
  const t = asked.get(id);
  if (t !== undefined && t !== 0 && now - t < cooldownMs) return false;
  asked.set(id, now);
  return true;
}
