export interface Event {
  type: string;
  properties?: unknown;
}
export interface Part {
  id?: string;
  sessionID?: string;
  messageID?: string;
  type?: string;
  text?: string;
  synthetic?: boolean;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export function claudeTool(tool: string, input: unknown): { tool_name: string; tool_input: Record<string, unknown> } {
  const a = obj(input);
  const file = str(a['filePath']) || str(a['path']);
  switch (tool) {
    case 'bash': {
      return { tool_name: 'Bash', tool_input: { command: str(a['command']) } };
    }
    case 'edit': {
      return { tool_name: 'Edit', tool_input: { file_path: file } };
    }
    case 'write': {
      return { tool_name: 'Write', tool_input: { file_path: file } };
    }
    case 'read': {
      return { tool_name: 'Read', tool_input: { file_path: file } };
    }
    default: {
      return { tool_name: tool, tool_input: a };
    }
  }
}

export function permissionTool(props: unknown): { tool_name: string; tool_input: Record<string, unknown> } {
  const p = obj(props);
  const kind = str(p['permission']) || str(p['type']);
  const meta = obj(p['metadata']);
  const patterns = Array.isArray(p['patterns']) ? p['patterns'].filter((x): x is string => typeof x === 'string') : [];
  if (kind === 'bash')
    return { tool_name: 'Bash', tool_input: { command: str(meta['command']) || patterns.join(' ') } };
  const file = str(meta['filepath']) || str(meta['filePath']) || (patterns[0] ?? '');
  if (kind === 'edit' || kind === 'write') return { tool_name: 'Edit', tool_input: { file_path: file } };
  return { tool_name: kind || 'permission', tool_input: { ...meta, ...(patterns.length > 0 ? { patterns } : {}) } };
}

export interface Tracker {
  sid: string;
  children: Set<string>;
  running: Set<string>;
}

export const newTracker = (): Tracker => ({ sid: '', children: new Set(), running: new Set() });

export interface Post {
  event: string;
  sid: string;
  extra?: Record<string, unknown>;
}

const sidOf = (props: Record<string, unknown>): string =>
  str(props['sessionID']) || str(obj(props['info'])['sessionID']) || str(obj(props['part'])['sessionID']);

export function onEvent(t: Tracker, e: Event): Post[] {
  const p = obj(e.properties);
  if (e.type === 'session.created') {
    const info = obj(p['info']);
    const id = str(info['id']) || str(p['sessionID']);
    if (str(info['parentID'])) {
      t.children.add(id);
      return [];
    }
    if (!id || id === t.sid) return [];
    t.sid = id;
    return [{ event: 'SessionStart', sid: id }];
  }
  const sid = sidOf(p);
  if (!sid || t.children.has(sid) || (t.sid !== '' && sid !== t.sid)) return [];
  switch (e.type) {
    case 'session.idle': {
      t.running.clear();
      return [{ event: 'Stop', sid }];
    }
    case 'session.error': {
      const err = obj(p['error']);
      const message = str(obj(err['data'])['message']) || str(err['name']);
      if (str(err['name']) === 'MessageAbortedError') return [{ event: 'Interrupt', sid }];
      return [{ event: 'StopFailure', sid, extra: { error: message } }];
    }
    case 'permission.asked':
    case 'permission.updated': {
      return [{ event: 'PermissionRequest', sid, extra: permissionTool(p) }];
    }
    case 'permission.replied': {
      return [{ event: 'PostToolUse', sid, extra: { tool_name: '', tool_input: {} } }];
    }
    case 'message.part.updated': {
      const part = obj(p['part']);
      if (part['type'] !== 'tool') return [];
      const call = str(part['callID']);
      const state = obj(part['state']);
      const status = str(state['status']);
      const tool = claudeTool(str(part['tool']), state['input']);
      if (status === 'running' && !t.running.has(call)) {
        t.running.add(call);
        return [{ event: 'PreToolUse', sid, extra: tool }];
      }
      if ((status === 'completed' || status === 'error') && t.running.delete(call))
        return [{ event: 'PostToolUse', sid, extra: tool }];
      return [];
    }
    default: {
      return [];
    }
  }
}

export function onPrompt(t: Tracker, sid: string, parts: readonly Part[]): { posts: Post[]; prompt: string } | null {
  if (!sid || t.children.has(sid)) return null;
  const posts: Post[] = [];
  if (sid !== t.sid) {
    t.sid = sid;
    posts.push({ event: 'SessionStart', sid });
  }
  const prompt = parts
    .filter((p) => p.type === 'text' && p.synthetic !== true)
    .map((p) => p.text ?? '')
    .join('\n')
    .trim();
  posts.push({ event: 'UserPromptSubmit', sid, extra: { prompt } });
  return { posts, prompt };
}

export function contextPart(parts: readonly Part[], text: string): Part | null {
  const first = parts[0];
  const id = first?.id ?? '';
  const sessionID = first?.sessionID ?? '';
  const messageID = first?.messageID ?? '';
  if (!text || !id || !sessionID || !messageID) return null;
  return {
    id: `${id}t`,
    sessionID,
    messageID,
    type: 'text',
    text,
    synthetic: true,
  };
}
