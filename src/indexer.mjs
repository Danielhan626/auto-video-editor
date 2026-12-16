import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  atomicJson, exists, identity, readJson, round, run, which,
} from './utils.mjs';

const EXT = {
  video: new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm', '.mts', '.m2ts', '.mpg', '.mpeg', '.wmv', '.flv', '.ts', '.3gp']),
  image: new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tiff', '.tif', '.gif', '.avif']),
  audio: new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.wma']),
};

const CATEGORY_HINTS = {
  hook: ['开场', '痛点', '对比', 'before', 'hook', 'intro', '问题'],
  product: ['产品', '主图', '展示', '外观', '包装', '开箱', 'product', 'pack', 'box'],
  detail: ['细节', '特写', '近景', '材质', '做工', 'closeup', 'detail', 'texture'],
  use: ['使用', '演示', '实测', '操作', '场景', 'usage', 'demo', 'wear', '手持'],
  close: ['结尾', '下单', '优惠', 'cta', 'ending', 'outro', '行动'],
};

function detectType(file) {
  const ext = path.extname(file).toLowerCase();
  for (const [type, set] of Object.entries(EXT)) {
    if (set.has(ext)) return type;
  }
  return null;
}

function inferCategory(relative, name) {
  const text = `${relative} ${name}`.toLowerCase();
  let best = 'product';
  let score = 0;
  for (const [cat, words] of Object.entries(CATEGORY_HINTS)) {
    let hit = 0;
    for (const w of words) if (text.includes(w.toLowerCase())) hit += 1;
    if (hit > score) { score = hit; best = cat; }
  }
  return best;
}

function inferTags(relative, name) {
  const base = name.replace(/\.[^.]+$/, '');
  const parts = `${relative} ${base}`
    .split(/[\\/\s_\-\.]+/)
    .map((s) => s.trim())
    .filter((s) => s && s.length <= 24);
  return [...new Set(parts)].slice(0, 24);
}

async function probe(ffprobe, file) {
  const { stdout } = await run(ffprobe, [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    file,
  ]);
  const info = JSON.parse(stdout || '{}');
  const streams = info.streams || [];
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(info.format?.duration || video?.duration || audio?.duration || 0);
  let fps = 0;
  if (video?.avg_frame_rate && video.avg_frame_rate.includes('/')) {
    const [a, b] = video.avg_frame_rate.split('/').map(Number);
    if (b) fps = a / b;
  } else if (video?.r_frame_rate && video.r_frame_rate.includes('/')) {
    const [a, b] = video.r_frame_rate.split('/').map(Number);
    if (b) fps = a / b;
  }
  return {
    duration: round(duration || 0, 3),
    width: video?.width || 0,
    height: video?.height || 0,
    fps: round(fps || 0, 3),
    hasAudio: Boolean(audio),
    videoCodec: video?.codec_name || null,
    audioCodec: audio?.codec_name || null,
  };
}

async function walk(root) {
  const out = [];
  async function visit(dir) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  await visit(root);
  return out;
}

/**
 * Scan a footage directory and write index.json
 */
export async function buildIndex(libraryDir, indexPath, options = {}) {
  const root = path.resolve(libraryDir);
  if (!(await exists(root))) throw new Error(`素材目录不存在: ${root}`);
  const ffprobe = options.ffprobe || await which('ffprobe');
  const files = await walk(root);
  const assets = [];
  let scanned = 0;

  for (const file of files) {
    const type = detectType(file);
    if (!type) continue;
    scanned += 1;
    const relative = path.relative(root, file);
    const name = path.basename(file);
    const st = await stat(file);
    const item = {
      id: identity(file),
      path: file,
      relative: relative.replace(/\\/g, '/'),
      name,
      type,
      size: st.size,
      mtimeMs: st.mtimeMs,
      category: inferCategory(relative, name),
      tags: inferTags(relative, name),
      duration: 0,
      width: 0,
      height: 0,
      fps: 0,
      hasAudio: false,
      error: null,
    };
    try {
      if (type === 'image') {
        const meta = await probe(ffprobe, file);
        item.width = meta.width;
        item.height = meta.height;
        item.duration = 3;
      } else {
        Object.assign(item, await probe(ffprobe, file));
        if (type === 'video' && (!item.width || !item.duration)) {
          item.error = '无法读取有效视频流';
        }
      }
    } catch (err) {
      item.error = String(err.message || err).slice(0, 200);
    }
    assets.push(item);
    if (options.onProgress) options.onProgress(scanned, files.length, name);
  }

  const index = {
    version: 1,
    createdAt: new Date().toISOString(),
    root,
    count: assets.length,
    assets,
  };
  await atomicJson(indexPath, index);
  return index;
}

export async function loadIndex(indexPath) {
  const data = await readJson(indexPath, null);
  if (!data?.assets) throw new Error(`索引无效或不存在: ${indexPath}`);
  return data;
}
