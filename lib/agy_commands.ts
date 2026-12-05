import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { geminiDir } from './agy.ts';

const LISTED = ['skills', 'plugins'];

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {});

export function probeDir(gemini: string, tmpRoot = os.tmpdir()): string {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'thoth-agy-commands-'));
  try {
    const config = path.join(dir, 'config');
    fs.mkdirSync(config);
    for (const name of LISTED)
      if (fs.existsSync(path.join(gemini, 'config', name)))
        fs.symlinkSync(path.join(gemini, 'config', name), path.join(config, name), 'junction');
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return dir;
}

export function commandsIn(line: string): unknown[] | null {
  let j: unknown;
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  const update = obj(obj(obj(j)['params'])['update']);
  if (update['sessionUpdate'] !== 'available_commands_update') return null;
  const list = update['availableCommands'];
  return (Array.isArray(list) ? (list as unknown[]) : []).map((c) => {
    const o = obj(c);
    return { name: o['name'], description: o['description'], argumentHint: obj(o['input'])['hint'] };
  });
}

export function rpcError(line: string): string | null {
  let j: unknown;
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  const e = obj(j)['error'];
  if (e === undefined) return null;
  const m = obj(e)['message'];
  return typeof m === 'string' && m !== '' ? m : 'error';
}

export function initialized(line: string): boolean {
  try {
    const j = obj(JSON.parse(line));
    return j['id'] === 1 && 'result' in j;
  } catch {
    return false;
  }
}

const rpc = (id: number, method: string, params: Json): string =>
  `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;

export function ask(
  cwd: string,
  {
    timeout = 8000,
    closeMs = 1000,
    bin = 'agy',
    gemini = geminiDir(),
    tmpRoot = os.tmpdir(),
  }: { timeout?: number; closeMs?: number; bin?: string; gemini?: string; tmpRoot?: string } = {},
): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    let dir: string;
    let p: ChildProcessWithoutNullStreams;
    try {
      dir = probeDir(gemini, tmpRoot);
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const drop = (): void => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    };
    try {
      p = spawn(bin, ['acp', `--gemini_dir=${dir}`], { cwd, stdio: 'pipe', detached: process.platform !== 'win32' });
    } catch (error) {
      drop();
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    let buf = '';
    let over = false;
    const end = (err: Error | null, list?: unknown[]): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(late);
        p.stdout.destroy();
        p.stderr.destroy();
        drop();
        if (err) reject(err);
        else resolve(list ?? []);
      };
      const late = setTimeout(finish, closeMs);
      const pid = p.pid;
      if (pid !== undefined && process.platform !== 'win32')
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {}
      if (pid === undefined || p.exitCode !== null || p.signalCode !== null) {
        finish();
        return;
      }
      p.once('close', finish);
      p.kill('SIGKILL');
    };
    const timer = setTimeout(() => {
      end(new Error('Antigravity did not list its commands in time'));
    }, timeout);
    p.on('error', (e) => {
      end(e);
    });
    p.on('exit', () => {
      end(new Error('Antigravity ended before it listed its commands'));
    });
    p.stdin.on('error', () => {});
    p.stderr.resume();
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) {
        const failed = rpcError(l);
        if (failed !== null) {
          end(new Error(`Antigravity did not list its commands: ${failed}`));
          return;
        }
        const list = commandsIn(l);
        if (list !== null) {
          end(null, list);
          return;
        }
        if (initialized(l)) p.stdin.write(rpc(2, 'session/new', { cwd, mcpServers: [] }));
      }
    });
    p.stdin.write(rpc(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} }));
  });
}
