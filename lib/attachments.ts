import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic)$/i;
const EXTS =
  'png|jpe?g|gif|webp|heic|pdf|txt|md|csv|tsv|json|ya?ml|xml|html?|log|ipynb|py|js|ts|swift|java|go|rs|c|cpp|h|rb|sh|sql';
export const ATTACH_EXT = new RegExp(String.raw`\.(${EXTS})$`, 'i');
export function attachmentType(file: string): { mime: string } | null {
  if (!ATTACH_EXT.test(file)) return null;
  const ext = path.extname(file).slice(1).toLowerCase();
  if (IMAGE_EXT.test(file)) return { mime: 'image/' + ext.replace('jpg', 'jpeg') };
  if (ext === 'pdf') return { mime: 'application/pdf' };
  return { mime: 'text/plain; charset=utf-8' };
}

export async function attachmentFile(
  requested: string,
  dir: string,
): Promise<{ code: 403 | 404 } | { real: string; headers: Record<string, string> }> {
  const p = path.resolve(requested);
  const type = attachmentType(p);
  if (!p.startsWith(dir + path.sep) || !type) return { code: 403 };
  let real: string, realDir: string;
  try {
    [real, realDir] = await Promise.all([fs.promises.realpath(p), fs.promises.realpath(dir)]);
  } catch {
    return { code: 404 };
  }
  if (!real.startsWith(realDir + path.sep)) return { code: 403 };
  const safe = type.mime === 'application/pdf' ? {} : { 'Content-Security-Policy': "sandbox; default-src 'none'" };
  return {
    real,
    headers: {
      'Content-Type': type.mime,
      'Cache-Control': 'max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      ...safe,
    },
  };
}
export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_UPLOAD_BODY = Math.ceil((((MAX_BYTES * 4) / 3) * 65) / 64) + 64 * 1024;

export function uploadFileName(
  name: string | null | undefined,
  now: number = Date.now(),
  rand: string = crypto.randomBytes(3).toString('hex'),
): string {
  const base = path.basename(name ?? '');
  const m = /\.([A-Za-z\d]{1,8})$/.exec(base);
  if (m && !ATTACH_EXT.test(base)) throw new Error(`Files of type .${(m[1] ?? '').toLowerCase()} cannot be attached`);
  const ext = m ? '.' + (m[1] ?? '').toLowerCase().replace('jpeg', 'jpg') : '.png';
  const stem = (m ? base.slice(0, -m[0].length) : base)
    .replaceAll(/[^\w.-]+/g, '-')
    .replaceAll(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40);
  return `${String(now)}-${rand}${stem ? '-' + stem : ''}${ext}`;
}

export interface Upload {
  name?: string | null;
  data?: string | null;
}

export interface SavedUpload {
  path: string;
  name: string;
  bytes: number;
}

export function saveUpload(dir: string, { name, data }: Upload = {}): SavedUpload {
  const file = uploadFileName(name);
  const b64 = data ?? '';
  if (b64.length > MAX_UPLOAD_BODY) throw new Error('The file is larger than 20 MB');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length === 0) throw new Error('The file is empty');
  if (buf.length > MAX_BYTES) throw new Error('The file is larger than 20 MB');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const p = path.join(dir, file);
  fs.writeFileSync(p, buf, { flag: 'wx', mode: 0o600 });
  return { path: p, name: file, bytes: buf.length };
}

function isFile(p: string): boolean {
  try {
    return fs.lstatSync(p).isFile();
  } catch {
    return false;
  }
}

export interface AttachmentOptions {
  onlyIn?: string;
}

export function attachmentPaths(attachments: unknown, { onlyIn = '' }: AttachmentOptions = {}): string[] {
  if (attachments === undefined || attachments === null) return [];
  if (!Array.isArray(attachments)) return [];
  const list = attachments as unknown[];
  if (list.length > 20) throw new Error('At most 20 attachments');
  const root = onlyIn ? path.resolve(onlyIn) : '';
  return list.map((p) => {
    if (!isAttachment(p, root)) throw new Error('Attachment not found');
    return p;
  });
}

function isAttachment(p: unknown, root: string): p is string {
  return (
    typeof p === 'string' &&
    path.isAbsolute(p) &&
    ATTACH_EXT.test(p) &&
    !/\s/.test(p) &&
    (!root || (path.resolve(p) === p && path.dirname(p) === root && isFile(p))) &&
    fs.existsSync(p)
  );
}

export function existingAttachments(paths: unknown, dir: string): string[] {
  if (!Array.isArray(paths)) return [];
  const root = path.resolve(dir);
  return (paths as unknown[]).slice(0, 20).filter((p): p is string => isAttachment(p, root));
}

export function withAttachments(
  text: string | null | undefined,
  attachments: unknown,
  opts?: AttachmentOptions,
): string {
  return [(text ?? '').trim(), ...attachmentPaths(attachments, opts)].filter(Boolean).join(' ');
}

export const PATH_RE = new RegExp(String.raw`(\/[^\s'"]+\.(?:${EXTS}))(?=\s|$)`, 'gi');
export function keepAttachments(original: unknown, task: string, dir?: string | null): string {
  const lost = (String(original).match(PATH_RE) ?? []).filter(
    (p) => ((dir ?? '') === '' || (path.resolve(p) === p && path.dirname(p) === dir)) && !task.includes(p),
  );
  return [task, ...new Set(lost)].join(' ');
}
