import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile, readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FPS = 30;
export const RATIOS = {
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '3:4': [1080, 1440],
};

export const FONT_CANDIDATES = [
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
  'Noto Sans CJK SC',
  'Noto Sans CJK',
  'WenQuanYi Micro Hei',
  'DejaVu Sans',
];

export function identity(file) {
  return createHash('sha256').update(String(file).toLowerCase()).digest('hex').slice(0, 24);
}

export function round(n, digits = 3) {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

export function clean(value, limit = 2048) {
  return String(value ?? '').trim().slice(0, limit);
}

export function finite(value, fallback, min, max) {
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim())
    ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export async function exists(file) {
  try { await access(file); return true; } catch { return false; }
}

export async function atomicJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await rename(tmp, file);
}

export async function readJson(file, fallback = null) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

export async function run(exe, args, options = {}) {
  try {
    const { stdout, stderr } = await execute(exe, args, {
      timeout: options.timeout ?? 900_000,
      maxBuffer: 8_000_000,
      ...options,
    });
    return { stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (error) {
    const message = String(error.stderr || error.message).trim().split(/\r?\n/).slice(-6).join(' ');
    throw new Error(message.slice(-1200) || `命令失败: ${exe}`);
  }
}

export async function which(bin) {
  try {
    const { stdout } = await run('which', [bin]);
    return stdout.trim() || bin;
  } catch {
    return bin;
  }
}

export async function resolveFont() {
  for (const candidate of FONT_CANDIDATES) {
    if (candidate.includes('/') && await exists(candidate)) return candidate;
  }
  return 'Noto Sans CJK SC';
}

export function escapeFilterPath(file) {
  return String(file)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/,/g, '\\,')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export function stripPunctuation(text) {
  return String(text)
    .replace(/[\u3000\s]+/g, ' ')
    .replace(/[，。！？；：、,.!?;:"'\"\[\]()（）【】《》<>…—·]/g, '')
    .trim();
}

export function srtTime(seconds) {
  const total = Math.max(0, Math.round(seconds * 1000));
  const h = String(Math.floor(total / 3_600_000)).padStart(2, '0');
  const m = String(Math.floor((total % 3_600_000) / 60_000)).padStart(2, '0');
  const s = String(Math.floor((total % 60_000) / 1000)).padStart(2, '0');
  const ms = String(total % 1000).padStart(3, '0');
  return `${h}:${m}:${s},${ms}`;
}

export function assTime(seconds) {
  const total = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(total / 360_000);
  const m = String(Math.floor((total % 360_000) / 6_000)).padStart(2, '0');
  const s = String(Math.floor((total % 6_000) / 100)).padStart(2, '0');
  const cs = String(total % 100).padStart(2, '0');
  return `${h}:${m}:${s}.${cs}`;
}

export function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
