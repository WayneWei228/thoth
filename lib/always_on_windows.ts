import fs from 'node:fs';
import path from 'node:path';

import type { Deps } from './always_on.ts';
import { system32 } from './wsl_host.ts';

export const POWERCFG = 'powercfg.exe';
export const POWERSHELL = 'powershell.exe';
export const SCHTASKS = 'schtasks.exe';
export const WSLPATH = 'wslpath';
export const TASK = 'ThothWSL';

export function winExe(d: Pick<Deps, 'platform'>, name: string, systemRoot = process.env['SystemRoot']): string {
  if (d.platform !== 'win32') return name;
  return `${system32(systemRoot)}\\${name}`;
}
export const KEEPALIVE = 'thoth-keepalive';
export const TASK_PROGRAM = `/bin/bash -c "exec -a ${KEEPALIVE} /bin/sleep infinity"`;
export const KEEPALIVE_CMDLINE = `${KEEPALIVE} infinity`;
const STATE_FILE = 'always-on.json';

export type Key = 'STANDBYIDLE' | 'HIBERNATEIDLE' | 'LIDACTION';

export const SETTINGS: readonly { key: Key; sub: 'SUB_SLEEP' | 'SUB_BUTTONS' }[] = [
  { key: 'STANDBYIDLE', sub: 'SUB_SLEEP' },
  { key: 'HIBERNATEIDLE', sub: 'SUB_SLEEP' },
  { key: 'LIDACTION', sub: 'SUB_BUTTONS' },
];

export interface AcDc {
  ac: number;
  dc: number;
}

export type WinPower = Record<Key, AcDc | null>;

export type WinPlatform = 'wsl' | 'windows';

export interface WinSaved {
  version: 1;
  platform: WinPlatform;
  savedAt: string;
  servicesBefore: boolean;
  scheme: string | null;
  power: WinPower;
  wslconfig?: { exists: boolean; vmIdleTimeout: string | null; text?: string };
  taskBefore: boolean;
}

export function parseQuery(text: string): AcDc | null {
  const nums = text.match(/0x[0-9a-f]+/gi) ?? [];
  if (nums.length < 2) return null;
  const ac = Number.parseInt(defined(nums[nums.length - 2]), 16);
  const dc = Number.parseInt(defined(nums[nums.length - 1]), 16);
  return Number.isFinite(ac) && Number.isFinite(dc) ? { ac, dc } : null;
}

function defined(s: string | undefined): string {
  return s ?? '';
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function activeScheme(d: Deps): string | null {
  const r = d.run(winExe(d, POWERCFG), ['/getactivescheme']);
  if (r.code !== 0) return null;
  return GUID.exec(r.stdout)?.[0]?.toLowerCase() ?? null;
}

export function readWinPower(d: Deps, scheme = 'SCHEME_CURRENT'): WinPower {
  const out = {} as WinPower;
  for (const s of SETTINGS) {
    const r = d.run(winExe(d, POWERCFG), ['/query', scheme, s.sub, s.key]);
    out[s.key] = r.code === 0 ? parseQuery(r.stdout) : null;
  }
  return out;
}

export interface PowerCall {
  side: 'ac' | 'dc';
  key: Key;
  value: number;
}

export function powerChanges(now: WinPower): PowerCall[] {
  const out: PowerCall[] = [];
  for (const s of SETTINGS) {
    const v = now[s.key];
    if (!v) continue;
    if (v.ac !== 0) out.push({ side: 'ac', key: s.key, value: 0 });
    if (v.dc !== 0) out.push({ side: 'dc', key: s.key, value: 0 });
  }
  return out;
}

export function powerRestore(now: WinPower, before: WinPower): PowerCall[] {
  const out: PowerCall[] = [];
  for (const s of SETTINGS) {
    const b = before[s.key];
    const n = now[s.key];
    if (!b || !n) continue;
    if (b.ac !== n.ac) out.push({ side: 'ac', key: s.key, value: b.ac });
    if (b.dc !== n.dc) out.push({ side: 'dc', key: s.key, value: b.dc });
  }
  return out;
}

function subOf(key: Key): string {
  return SETTINGS.find((s) => s.key === key)?.sub ?? 'SUB_SLEEP';
}

export function powerArgs(c: PowerCall, scheme: string): string[] {
  return [c.side === 'ac' ? '/setacvalueindex' : '/setdcvalueindex', scheme, subOf(c.key), c.key, String(c.value)];
}

const LID = ['do nothing', 'sleep', 'hibernate', 'shut down'];
const SIDE = { ac: 'on AC power', dc: 'on battery' } as const;

function valueWords(key: Key, v: number): string {
  if (key === 'LIDACTION') return LID[v] ?? `action ${String(v)}`;
  if (v === 0) return 'never';
  return v % 60 === 0 ? `after ${String(v / 60)} min` : `after ${String(v)} s`;
}

const NAME: Record<Key, string> = {
  STANDBYIDLE: 'sleep',
  HIBERNATEIDLE: 'hibernate',
  LIDACTION: 'closing the lid',
};

export function describeCall(c: PowerCall): string {
  return `${NAME[c.key]} ${SIDE[c.side]} is now: ${valueWords(c.key, c.value)}`;
}

function applyPower(d: Deps, calls: readonly PowerCall[], scheme: string, admin: string[]): void {
  if (calls.length === 0) {
    d.log('   Nothing to change: the power settings were already right.');
    return;
  }
  const lines = [...calls.map((c) => powerArgs(c, scheme)), ['/setactive', 'SCHEME_CURRENT']];
  for (const [i, args] of lines.entries()) {
    const r = d.run(winExe(d, POWERCFG), args);
    if (r.code !== 0) {
      d.log(`   powercfg ${args.join(' ')} failed: ${firstLine(r.stderr || r.stdout)}`);
      for (const a of lines.slice(i)) admin.push(`powercfg ${a.join(' ')}`);
      return;
    }
    const c = calls[i];
    if (c) d.log(`   changed: ${describeCall(c)} (powercfg ${args.join(' ')})`);
  }
}

function firstLine(s: string): string {
  return s.trim().split(/\r?\n/)[0] ?? '';
}

export function getIdle(text: string): string | null {
  let inWsl2 = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head?.[1] !== undefined) {
      inWsl2 = head[1].trim().toLowerCase() === 'wsl2';
      continue;
    }
    const kv = /^vmIdleTimeout\s*=\s*(.*)$/i.exec(line);
    if (inWsl2 && kv?.[1] !== undefined) return kv[1].trim();
  }
  return null;
}

export function setIdle(text: string, value: string | null): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text === '' ? [] : text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  let inWsl2 = false;
  let wsl2At = -1;
  let found = false;
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head?.[1] !== undefined) {
      inWsl2 = head[1].trim().toLowerCase() === 'wsl2';
      out.push(raw);
      if (inWsl2 && wsl2At < 0) wsl2At = out.length;
      continue;
    }
    if (inWsl2 && /^vmIdleTimeout\s*=/i.test(line)) {
      if (!found && value !== null) out.push(`vmIdleTimeout=${value}`);
      found = true;
      continue;
    }
    out.push(raw);
  }
  if (!found && value !== null) {
    if (wsl2At >= 0) out.splice(wsl2At, 0, `vmIdleTimeout=${value}`);
    else {
      if (out.length > 0 && out[out.length - 1]?.trim() !== '') out.push('');
      out.push('[wsl2]', `vmIdleTimeout=${value}`);
    }
  }
  return out.length === 0 ? '' : out.join(eol) + eol;
}

export function windowsUser(d: Deps): { profile: string; account: string } {
  const r = d.run(POWERSHELL, [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath('UserProfile'); [Security.Principal.WindowsIdentity]::GetCurrent().Name",
  ]);
  const [winProfile = '', account = ''] = r.stdout
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim());
  if (r.code !== 0 || !/^[A-Za-z]:\\/.test(winProfile) || account === '') {
    throw new Error(
      `could not ask Windows for the user folder (powershell.exe: ${firstLine(r.stderr) || 'no answer'}). Is WSL interop on? Run: thoth doctor`,
    );
  }
  const p = d.run(WSLPATH, ['-u', winProfile]);
  const profile = p.stdout.trim();
  if (p.code !== 0 || !profile.startsWith('/'))
    throw new Error(`wslpath -u ${winProfile} failed: ${firstLine(p.stderr)}`);
  return { profile, account };
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function psQuote(s: string): string {
  return `'${s.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;
}

export function checkDistro(distro: string | undefined): string {
  if (distro === undefined || !/^[\w.-]+$/.test(distro)) {
    throw new Error(
      `the WSL distro name is missing or unusual (WSL_DISTRO_NAME=${distro ?? ''}); run thoth always-on in a WSL terminal`,
    );
  }
  return distro;
}

export function taskCommand(distro: string, account: string): string {
  const user = psQuote(account);
  const register = `Register-ScheduledTask -TaskName '${TASK}' -Action $a -Trigger $t`;
  return [
    `$a = New-ScheduledTaskAction -Execute 'wsl.exe' -Argument ${psQuote(`-d ${distro} --exec ${TASK_PROGRAM}`)}`,
    '$t = New-ScheduledTaskTrigger -AtStartup',
    `$p = New-ScheduledTaskPrincipal -UserId ${user} -LogonType S4U`,
    '$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -Hidden',
    `try { ${register} -Principal $p -Settings $s -Force -ErrorAction Stop | Out-Null } ` +
      `catch { if ("$($_.FullyQualifiedErrorId)" -notmatch '0x80070005') { throw }; ` +
      `$c = Get-Credential -UserName ${user} -Message ${psQuote(`Windows password of ${account}: the task ${TASK} starts WSL as this user at boot`)}; ` +
      `if (-not $c) { throw '${TASK} was not created: no password was given' }; ` +
      `${register} -Settings $s -User $c.UserName -Password $c.GetNetworkCredential().Password -Force | Out-Null }`,
    START_TASK,
  ].join('; ');
}

export const ADMIN_ONLY =
  'if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 5 }; ';

const START_TASK = `Start-ScheduledTask -TaskName '${TASK}'`;

export function taskRunning(d: Deps): boolean {
  return d.run('pgrep', ['-x', '-f', KEEPALIVE_CMDLINE]).code === 0;
}

export function taskExists(d: Deps): boolean {
  return d.run(SCHTASKS, ['/query', '/tn', TASK]).code === 0;
}

function servicesInstalled(d: Deps): boolean {
  return d.run(d.services, ['installed']).code === 0;
}

const isAcDc = (x: unknown): x is AcDc => {
  if (typeof x !== 'object' || x === null) return false;
  const v = x as Partial<AcDc>;
  const n = (y: unknown): boolean => typeof y === 'number' && Number.isInteger(y) && y >= 0 && y < 2 ** 32;
  return n(v.ac) && n(v.dc);
};

export function readWinSaved(d: Deps, platform: WinPlatform = 'wsl'): WinSaved | null {
  const file = path.join(d.stateDir, STATE_FILE);
  const text = readText(file);
  if (text === null) return null;
  const bad = new Error(`${file} is not valid; remove it or fix it by hand`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw bad;
  }
  if (typeof parsed !== 'object' || parsed === null) throw bad;
  const v = parsed as Partial<WinSaved>;
  if (v.version !== 1 || v.platform !== platform) throw bad;
  const p = v.power as Partial<WinPower> | undefined;
  const w = v.wslconfig;
  const idleOk = (x: unknown): boolean => x === null || (typeof x === 'string' && /^-?\d{1,12}$/.test(x));
  if (
    !p ||
    !SETTINGS.every((s) => p[s.key] === null || isAcDc(p[s.key])) ||
    (platform === 'wsl' &&
      (!w ||
        typeof w.exists !== 'boolean' ||
        !idleOk(w.vmIdleTimeout) ||
        (w.text !== undefined && typeof w.text !== 'string'))) ||
    (v.scheme !== null && !(typeof v.scheme === 'string' && GUID.test(v.scheme) && v.scheme.length === 36))
  ) {
    throw bad;
  }
  const power = {} as WinPower;
  for (const s of SETTINGS) power[s.key] = p[s.key] ?? null;
  return {
    version: 1,
    platform,
    savedAt: String(v.savedAt),
    servicesBefore: v.servicesBefore === true,
    scheme: v.scheme ?? null,
    power,
    ...(platform === 'wsl' && w
      ? {
          wslconfig: {
            exists: w.exists,
            vmIdleTimeout: w.vmIdleTimeout,
            ...(typeof w.text === 'string' ? { text: w.text } : {}),
          },
        }
      : {}),
    taskBefore: v.taskBefore === true,
  };
}

function writeWinSaved(d: Deps, s: WinSaved): void {
  fs.mkdirSync(d.stateDir, { recursive: true });
  const file = path.join(d.stateDir, STATE_FILE);
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

function adminError(cmds: readonly string[], again: string, where = ' in WSL'): Error {
  return new Error(
    'some steps need Windows administrator rights, and this window does not have them. Those steps were not done. ' +
      'In Windows: open the Start menu, type PowerShell, right-click Windows PowerShell, choose "Run as administrator" ' +
      '(Windows asks you to confirm), and run:\n' +
      cmds.map((c) => `  ${c}\n`).join('') +
      `Then run again${where}: ${again}`,
  );
}

function powerLines(v: WinPower): string[] {
  return SETTINGS.map((s) => {
    const x = v[s.key];
    const name = s.key === 'LIDACTION' ? 'closing the lid' : `${NAME[s.key]} after`;
    if (!x) return `${name}: not known on this PC`;
    return `${name}: ${valueWords(s.key, x.ac)} on AC power, ${valueWords(s.key, x.dc)} on battery`;
  });
}

function powerOk(v: WinPower): boolean {
  return powerChanges(v).length === 0;
}

export function enableWsl(d: Deps): void {
  const distro = checkDistro(d.distro);
  const saved = readWinSaved(d);
  const user = windowsUser(d);
  const cfgFile = path.join(user.profile, '.wslconfig');
  const cfgText = readText(cfgFile);
  const scheme = saved ? saved.scheme : activeScheme(d);
  const now = readWinPower(d, scheme ?? 'SCHEME_CURRENT');
  const taskNow = taskExists(d);
  const state: WinSaved = saved ?? {
    version: 1,
    platform: 'wsl',
    savedAt: new Date().toISOString(),
    servicesBefore: servicesInstalled(d),
    scheme,
    power: now,
    wslconfig: {
      exists: cfgText !== null,
      vmIdleTimeout: getIdle(cfgText ?? ''),
      ...(cfgText === null ? {} : { text: cfgText }),
    },
    taskBefore: taskNow,
  };
  if (!saved) writeWinSaved(d, state);
  const admin: string[] = [];
  d.log('1. Services: the Thoth server and brain run as systemd user services in WSL, restart when they stop.');
  if (d.run(d.services, ['install'], true).code !== 0) {
    throw new Error(
      'installing the services failed (see above). Run: thoth doctor, then thoth always-on again, or thoth always-on --undo',
    );
  }
  d.log('2. Power: Windows does not sleep or hibernate, on AC power and on battery, and closing the lid does nothing.');
  applyPower(d, powerChanges(now), scheme ?? 'SCHEME_CURRENT', admin);
  d.log(`3. WSL keeps running: vmIdleTimeout=-1 in ${cfgFile}, and the task ${TASK} starts WSL at boot.`);
  if (getIdle(cfgText ?? '') === '-1') d.log('   .wslconfig: already right.');
  else {
    fs.writeFileSync(cfgFile, setIdle(cfgText ?? '', '-1'));
    d.log('   .wslconfig: changed. It counts from the next start of WSL (after a Windows restart).');
  }
  let task = taskNow;
  if (taskNow) d.log(`   task ${TASK}: already there.`);
  else {
    const cmd = taskCommand(distro, user.account);
    d.run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `${ADMIN_ONLY}${cmd}`]);
    task = taskExists(d);
    if (task) d.log(`   task ${TASK}: created.`);
    else admin.push(cmd);
  }
  if (task) {
    if (taskRunning(d)) d.log(`   task ${TASK}: running, so WSL stays on when this window closes.`);
    else if (d.run(SCHTASKS, ['/run', '/tn', TASK]).code === 0)
      d.log(`   task ${TASK}: start requested. To see that it runs: thoth always-on --status`);
    else admin.push(START_TASK);
  }
  if (admin.length > 0) throw adminError(admin, 'thoth always-on');
  const after = readWinPower(d, scheme ?? 'SCHEME_CURRENT');
  if (!powerOk(after))
    throw new Error(`the power settings are not right after powercfg: ${powerLines(after).join('; ')}`);
  for (const l of powerLines(after)) d.log(`   ${l}`);
  if (after.STANDBYIDLE && after.LIDACTION)
    d.log(
      '   Note: a closed laptop in a bag stays awake and can get warm. On battery it runs until the battery is empty.',
    );
  d.log(
    `4. Reboot: after a Windows restart the task ${TASK} starts WSL without a login, and systemd starts the Thoth services.`,
  );
  d.log('Done. To undo: thoth always-on --undo');
}

export function undoWsl(d: Deps): void {
  const saved = readWinSaved(d);
  if (!saved) {
    d.log('Nothing to undo: thoth always-on was not run on this computer (no saved settings).');
    return;
  }
  const admin: string[] = [];
  const scheme = saved.scheme ?? 'SCHEME_CURRENT';
  applyPower(d, powerRestore(readWinPower(d, scheme), saved.power), scheme, admin);
  const cfgFile = path.join(windowsUser(d).profile, '.wslconfig');
  const cfgText = readText(cfgFile);
  const before = saved.wslconfig ?? { exists: false, vmIdleTimeout: null };
  const original = before.exists ? (before.text ?? null) : '';
  if (cfgText !== null && original !== null && cfgText === setIdle(original, '-1')) {
    if (before.exists) fs.writeFileSync(cfgFile, original);
    else fs.rmSync(cfgFile, { force: true });
    d.log('.wslconfig is back to what it was.');
  } else if (cfgText !== null && getIdle(cfgText) !== before.vmIdleTimeout) {
    fs.writeFileSync(cfgFile, setIdle(cfgText, before.vmIdleTimeout));
    d.log('.wslconfig: vmIdleTimeout is back to what it was.');
  }
  if (!saved.taskBefore && taskExists(d)) {
    if (d.run(SCHTASKS, ['/delete', '/tn', TASK, '/f']).code === 0) {
      d.log(`Task ${TASK} removed.`);
      if (d.run('pkill', ['-x', '-f', KEEPALIVE_CMDLINE]).code === 0) d.log(`Its process ${KEEPALIVE} is stopped.`);
    } else admin.push(`Unregister-ScheduledTask -TaskName '${TASK}' -Confirm:$false`);
  }
  if (admin.length > 0) throw adminError(admin, 'thoth always-on --undo');
  const left = powerRestore(readWinPower(d, scheme), saved.power);
  if (left.length > 0) throw new Error(`the power settings are not back yet: ${left.map(describeCall).join('; ')}`);
  d.log('Power settings are back to what they were.');
  if (saved.servicesBefore) {
    d.log(
      'The services were installed before thoth always-on, so they stay (remove them with: thoth services uninstall).',
    );
  } else if (d.run(d.services, ['uninstall'], true).code !== 0) {
    throw new Error('removing the services failed (see above); the saved settings are kept');
  }
  fs.rmSync(path.join(d.stateDir, STATE_FILE), { force: true });
  d.log('Undo done.');
}

export interface DoctorRow {
  kind: 'ok' | 'bad' | 'warn';
  title: string;
  fix: string;
  cause?: string;
}

function powerRows(d: Deps): DoctorRow[] {
  const power = readWinPower(d);
  return powerLines(power).map((l, i) => {
    const s = SETTINGS[i];
    const v = s ? power[s.key] : null;
    const good = v === null || (v.ac === 0 && v.dc === 0);
    return { kind: good ? 'ok' : 'bad', title: `power: ${l}`, fix: good ? '' : 'thoth always-on' };
  });
}

function items(d: Deps): DoctorRow[] {
  const rows: DoctorRow[] = powerRows(d);
  const row = (good: boolean, title: string): void => {
    rows.push({ kind: good ? 'ok' : 'bad', title, fix: good ? '' : 'thoth always-on' });
  };
  let idle: string | null = null;
  let cfg = '%USERPROFILE%\\.wslconfig';
  try {
    cfg = path.join(windowsUser(d).profile, '.wslconfig');
    idle = getIdle(readText(cfg) ?? '');
  } catch {}
  row(idle === '-1', `${cfg}: vmIdleTimeout ${idle ?? 'not set'} (-1 = WSL never stops when idle)`);
  const task = taskExists(d);
  row(task, `task ${TASK} (starts WSL at boot): ${task ? 'there' : 'missing'}`);
  if (task) {
    const running = taskRunning(d);
    row(
      running,
      `task ${TASK} keeps WSL running: ${running ? 'yes' : 'no (WSL stops when its last window closes, until Windows restarts)'}`,
    );
  }
  const services = servicesInstalled(d);
  row(services, `services: ${services ? 'installed' : 'not installed'}`);
  return rows;
}

export function wslRows(d: Deps): DoctorRow[] {
  if (!readWinSaved(d)) {
    return [
      {
        kind: 'warn',
        title: 'always-on is off: Windows may sleep, and WSL stops when its last window closes',
        fix: 'To keep this computer on: thoth always-on',
      },
    ];
  }
  return items(d);
}

export function statusWsl(d: Deps): void {
  const saved = readWinSaved(d);
  d.log(`always-on: ${saved ? `on since ${saved.savedAt}` : 'off'}`);
  for (const r of items(d))
    d.log(`${r.title}${saved && r.kind !== 'ok' ? '   (not right; fix: thoth always-on)' : ''}`);
}

const NATIVE_AGAIN = 'thoth always-on';
export const NATIVE_TASKS = ['ThothServer', 'ThothBrain'] as const;
const NATIVE_REBOOT =
  'after a Windows restart someone must log on once (or Windows signs in by itself); then the tasks start Thoth.';

function nativeTasks(d: Deps): { name: string; there: boolean }[] {
  return NATIVE_TASKS.map((name) => ({
    name,
    there: d.run(winExe(d, SCHTASKS), ['/query', '/tn', name]).code === 0,
  }));
}

function taskRow(t: { name: string; there: boolean }): DoctorRow {
  return t.there
    ? { kind: 'ok', title: `task ${t.name} (starts Thoth at logon): there`, fix: '' }
    : {
        kind: 'bad',
        title: `task ${t.name} (starts Thoth at logon): missing, so Thoth does not start after a restart`,
        fix: 'install Thoth again with the Windows installer (it creates the task)',
        cause: 'Without the task, this computer stays offline after Windows restarts until someone starts Thoth.',
      };
}

export function enableNative(d: Deps): void {
  const saved = readWinSaved(d, 'windows');
  const scheme = saved ? saved.scheme : activeScheme(d);
  const now = readWinPower(d, scheme ?? 'SCHEME_CURRENT');
  const state: WinSaved = saved ?? {
    version: 1,
    platform: 'windows',
    savedAt: new Date().toISOString(),
    servicesBefore: false,
    scheme,
    power: now,
    taskBefore: false,
  };
  if (!saved) writeWinSaved(d, state);
  const admin: string[] = [];
  d.log('1. Power: Windows does not sleep or hibernate, on AC power and on battery, and closing the lid does nothing.');
  applyPower(d, powerChanges(now), scheme ?? 'SCHEME_CURRENT', admin);
  if (admin.length > 0) throw adminError(admin, NATIVE_AGAIN, '');
  const after = readWinPower(d, scheme ?? 'SCHEME_CURRENT');
  if (!powerOk(after))
    throw new Error(`the power settings are not right after powercfg: ${powerLines(after).join('; ')}`);
  for (const l of powerLines(after)) d.log(`   ${l}`);
  if (after.STANDBYIDLE && after.LIDACTION)
    d.log(
      '   Note: a closed laptop in a bag stays awake and can get warm. On battery it runs until the battery is empty.',
    );
  d.log('2. Start at logon: the Scheduled Tasks of the Thoth installer start the server and the brain.');
  for (const t of nativeTasks(d)) {
    const r = taskRow(t);
    d.log(`   ${r.title}${r.kind === 'ok' ? '' : `. Fix: ${r.fix}`}`);
  }
  d.log(`3. Reboot: ${NATIVE_REBOOT}`);
  d.log('Done. To undo: thoth always-on --undo');
}

export function undoNative(d: Deps): void {
  const saved = readWinSaved(d, 'windows');
  if (!saved) {
    d.log('Nothing to undo: thoth always-on was not run on this computer (no saved settings).');
    return;
  }
  const admin: string[] = [];
  const scheme = saved.scheme ?? 'SCHEME_CURRENT';
  applyPower(d, powerRestore(readWinPower(d, scheme), saved.power), scheme, admin);
  if (admin.length > 0) throw adminError(admin, 'thoth always-on --undo', '');
  const left = powerRestore(readWinPower(d, scheme), saved.power);
  if (left.length > 0) throw new Error(`the power settings are not back yet: ${left.map(describeCall).join('; ')}`);
  d.log('Power settings are back to what they were.');
  fs.rmSync(path.join(d.stateDir, STATE_FILE), { force: true });
  d.log('Undo done.');
}

export function nativeRows(d: Deps): DoctorRow[] {
  if (!readWinSaved(d, 'windows')) {
    return [
      {
        kind: 'warn',
        title: 'always-on is off: Windows may sleep, and then this computer is offline',
        fix: 'To keep this computer on: thoth always-on',
      },
    ];
  }
  return powerRows(d);
}

export function statusNative(d: Deps): void {
  const saved = readWinSaved(d, 'windows');
  d.log(`always-on: ${saved ? `on since ${saved.savedAt}` : 'off'}`);
  for (const r of [...powerRows(d), ...nativeTasks(d).map(taskRow)])
    d.log(`${r.title}${saved && r.kind !== 'ok' ? `   (not right; fix: ${r.fix})` : ''}`);
}
