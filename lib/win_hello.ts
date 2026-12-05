import { spawn } from 'node:child_process';
import crypto from 'node:crypto';

import { signedText, tokenOk, validKey, verify } from './local_auth.ts';
import type { Pending, Reply } from './local_auth.ts';
import { powershellArgs, powershellExe } from './procs.ts';

export type HelloResult = { publicKey: string; signature: string } | { cancelled: true } | { error: string };

const NO_ANSWER = 'Windows Hello did not answer';

export const helloAccount = (home: string): string =>
  `Thoth-${crypto.createHash('sha256').update(home).digest('hex').slice(0, 12)}`;

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

const PRELUDE = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'function Out($o) { [Console]::Out.Write(($o | ConvertTo-Json -Compress)); exit 0 }',
  'try {',
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  '$null = [Windows.Security.Credentials.KeyCredentialManager, Windows.Security.Credentials, ContentType = WindowsRuntime]',
  '$null = [Windows.Security.Cryptography.CryptographicBuffer, Windows.Security.Cryptography, ContentType = WindowsRuntime]',
  '$null = [Windows.Security.Cryptography.Core.CryptographicPublicKeyBlobType, Windows.Security.Cryptography.Core, ContentType = WindowsRuntime]',
  "$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
  'function Await($op, [Type]$t) {',
  '  $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op))',
  '  while (-not $task.IsCompleted) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 40 }',
  '  if ($task.IsFaulted) { throw $task.Exception.InnerException }',
  '  $task.Result',
  '}',
];
const END = ['} catch { Out @{ error = "Windows Hello: $($_.Exception.Message)" } }'];

export const CHECK_SCRIPT = [
  ...PRELUDE,
  'Out @{ supported = [bool](Await ([Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()) ([bool])) }',
  ...END,
].join('\n');

export function signScript(o: { account: string; message: string; label: string }): string {
  return [
    ...PRELUDE,
    `$account = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(o.account)}'))`,
    `$label = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(o.label)}'))`,
    `$data = [Windows.Security.Cryptography.CryptographicBuffer]::DecodeFromBase64String('${b64(o.message)}')`,
    '$f = New-Object System.Windows.Forms.Form -Property @{ Text = "Thoth"; TopMost = $true; ShowInTaskbar = $true; FormBorderStyle = "FixedDialog"; ControlBox = $false; StartPosition = "Manual"; Width = 520; Height = 150 }',
    '$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea',
    '$f.Location = New-Object System.Drawing.Point(([int]($wa.Left + ($wa.Width - $f.Width) / 2)), ([int]($wa.Top + 40)))',
    '$l = New-Object System.Windows.Forms.Label -Property @{ Dock = "Fill"; Padding = (New-Object System.Windows.Forms.Padding(14)); Font = (New-Object System.Drawing.Font("Segoe UI", 10)) }',
    '$l.Text = "Thoth asks you to confirm:`r`n$label`r`n`r`nUse Windows Hello (face, fingerprint or PIN) to go on, or Cancel."',
    '$f.Controls.Add($l); $f.Show(); $f.Activate(); [System.Windows.Forms.Application]::DoEvents()',
    '$M = [Windows.Security.Credentials.KeyCredentialManager]',
    '$RT = [Windows.Security.Credentials.KeyCredentialRetrievalResult]',
    '$r = Await ($M::OpenAsync($account)) ($RT)',
    "if ($r.Status -eq 'NotFound') { $r = Await ($M::RequestCreateAsync($account, [Windows.Security.Credentials.KeyCredentialCreationOption]::FailIfExists)) ($RT) }",
    "if ($r.Status -eq 'UserCanceled') { Out @{ cancelled = $true } }",
    'if ($r.Status -ne \'Success\') { Out @{ error = "Windows Hello: $($r.Status)" } }',
    '$pub = [Windows.Security.Cryptography.CryptographicBuffer]::EncodeToBase64String($r.Credential.RetrievePublicKey([Windows.Security.Cryptography.Core.CryptographicPublicKeyBlobType]::X509SubjectPublicKeyInfo))',
    '$s = Await ($r.Credential.RequestSignAsync($data)) ([Windows.Security.Credentials.KeyCredentialOperationResult])',
    "if ($s.Status -eq 'UserCanceled') { Out @{ cancelled = $true } }",
    'if ($s.Status -ne \'Success\') { Out @{ error = "Windows Hello: $($s.Status)" } }',
    'Out @{ publicKey = $pub; signature = [Windows.Security.Cryptography.CryptographicBuffer]::EncodeToBase64String($s.Result) }',
    ...END,
  ].join('\n');
}

export const helloCommand = (script: string, env: NodeJS.ProcessEnv = process.env): [string, string[]] => [
  powershellExe(env),
  ['-STA', ...powershellArgs(script)],
];

const lastJson = (out: string): Record<string, unknown> | null => {
  const line = out.trim().split(/\r?\n/).pop() ?? '';
  try {
    const j: unknown = JSON.parse(line);
    return typeof j === 'object' && j !== null ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

export function parseHello(out: string): HelloResult {
  const j = lastJson(out);
  if (j?.['cancelled'] === true) return { cancelled: true };
  if (typeof j?.['error'] === 'string') return { error: j['error'].slice(0, 300) };
  if (typeof j?.['publicKey'] === 'string' && typeof j['signature'] === 'string')
    return { publicKey: j['publicKey'], signature: j['signature'] };
  return { error: NO_ANSWER };
}

export function parseSupported(out: string): boolean | null {
  const j = lastJson(out);
  if (typeof j?.['supported'] === 'boolean') return j['supported'];
  return typeof j?.['error'] === 'string' ? false : null;
}

export const CHECK_EVERY_MS = 10 * 60_000;
export const RETRY_MS = 60_000;
export const MAX_NO_ANSWER = 3;

export function checkStep(
  ready: boolean | null,
  misses: number,
  got: boolean | null,
): { ready: boolean | null; misses: number; nextMs: number } {
  if (got !== null) return { ready: got, misses: 0, nextMs: CHECK_EVERY_MS };
  const m = misses + 1;
  if (m >= MAX_NO_ANSWER) return { ready: ready ?? false, misses: 0, nextMs: CHECK_EVERY_MS };
  return { ready, misses: m, nextMs: RETRY_MS };
}

const isRsa = (key: string): boolean => {
  try {
    return (
      crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType ===
      'rsa'
    );
  } catch {
    return false;
  }
};

export type HelloStep = { cancel: true } | { refuse: string; status: number } | { key: string; signature: string };

export function helloStep(r: HelloResult, held = ''): HelloStep {
  if ('cancelled' in r) return { cancel: true };
  if ('error' in r) return { refuse: r.error, status: 400 };
  if (!validKey(r.publicKey) || !isRsa(r.publicKey)) return { refuse: 'Windows Hello gave no usable key', status: 400 };
  if (held && held !== r.publicKey)
    return {
      refuse: "Windows Hello used another key than before. Restart Thoth's server to use the new one",
      status: 400,
    };
  return { key: r.publicKey, signature: r.signature };
}

export const busyText = (label: string): string =>
  `Windows Hello is already open for: ${label || 'another confirmation'}. Finish or cancel that one first`;

export function promptReply<R extends { status: number; json: object }>(
  r: R,
  withToken: boolean,
): R | { status: number; json: object } {
  if (withToken || r.status !== 200) return r;
  return { status: 200, json: { ok: true } };
}

export const NOT_FROM_PAGE = 'Confirm in Thoth: press Confirm on the card “Needs your confirmation”';

export interface PromptDeps {
  block: string;
  fromPage: boolean;
  held: () => string;
  pin: (key: string) => void;
  now: () => number;
  waiting: (id: string) => Pending | null;
  busy: () => string;
  setBusy: (id: string) => void;
  sign: (p: Pending) => Promise<HelloResult>;
  cancel: (id: string) => void;
  confirm: (id: string, key: string, signature: string) => Promise<Reply>;
}

export async function helloPrompt(id: string, token: string, d: PromptDeps): Promise<Reply> {
  if (d.block) return { status: 400, json: { error: d.block } };
  if (!d.fromPage) return { status: 403, json: { error: NOT_FROM_PAGE, code: 'not-page' } };
  const p = d.waiting(id);
  if (p?.state !== 'waiting' || d.now() > p.expires)
    return { status: 410, json: { error: 'This confirmation is no longer waiting. Try again' } };
  const open = d.busy();
  if (open) return { status: 409, json: { error: busyText(d.waiting(open)?.label ?? ''), code: 'busy' } };
  d.setBusy(id);
  try {
    const step = helloStep(await d.sign(p), d.held());
    if ('cancel' in step) {
      d.cancel(id);
      return { status: 409, json: { error: 'Not confirmed, so nothing was done' } };
    }
    if ('refuse' in step) return { status: step.status, json: { error: step.refuse } };
    if (!verify(step.key, signedText(p.id, p.name), step.signature))
      return { status: 400, json: { error: 'The Windows Hello signature did not check out. Try again' } };
    d.pin(step.key);
    return promptReply(await d.confirm(id, step.key, step.signature), tokenOk(p, token));
  } finally {
    d.setBusy('');
  }
}

export function runHelper(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    const [exe, args] = helloCommand(script);
    let out = '';
    let child;
    try {
      child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch {
      resolve('');
      return;
    }
    const timer = setTimeout(() => child.kill(), Math.max(1000, timeoutMs));
    child.stdout.on('data', (d: Buffer) => {
      if (out.length < 20_000) out += d.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve('');
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

export async function helloSupported(): Promise<boolean | null> {
  return parseSupported(await runHelper(CHECK_SCRIPT, 30_000));
}

export async function helloSign(o: {
  account: string;
  message: string;
  label: string;
  timeoutMs: number;
}): Promise<HelloResult> {
  const out = await runHelper(signScript(o), o.timeoutMs);
  return out ? parseHello(out) : { error: NO_ANSWER };
}
