import { randomUUID } from 'node:crypto';
import { atomicJson, clean, finite, FPS, RATIOS, round } from './utils.mjs';

export { FPS, RATIOS };

export const STYLES = {
  douyin: { label: '抖音 · 快节奏', shot: 2.6, transition: 'cut', frames: 0, color: '&H00FFFFFF', margin: 0.18, font: 0.052 },
  red: { label: '小红书 · 体验分享', shot: 4.0, transition: 'fade', frames: 12, color: '&H00E4F2FF', margin: 0.16, font: 0.048 },
  wechat: { label: '视频号 · 清晰讲解', shot: 4.6, transition: 'fade', frames: 10, color: '&H00FFFFFF', margin: 0.15, font: 0.050 },
  shop: { label: '商品详情 · 卖点演示', shot: 3.4, transition: 'cut', frames: 0, color: '&H00FFFFFF', margin: 0.13, font: 0.047 },
};

const ROLE_WORDS = {
  hook: ['开场', '痛点', '困扰', '问题', '之前', '对比', '旧款', '还在', '总是', '为什么', '尴尬', '别再'],
  product: ['产品', '主图', '展示', '外观', '包装', '开箱', '全景', '正面', '静物', '这款'],
  detail: ['卖点', '细节', '特写', '近景', '材质', '做工', '纹理', '标签', '参数', '设计', '档位', '核心'],
  use: ['演示', '使用', '实测', '操作', '效果', '场景', '上手', '清洁', '清洗', '便携', '通勤', '收纳', '实拍', '佩戴', '一天'],
  close: ['行动', '下单', '购物', '领券', '优惠', '价格', '购买', '链接', '活动', '福利', '到手', '结尾', '赶紧', '点击'],
};

export const ROLE_LABEL = {
  hook: '开场／痛点',
  product: '产品全景',
  detail: '卖点特写',
  use: '使用／实测',
  close: '结尾／行动引导',
};

const normal = (value) => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function tokens(text) {
  const hits = new Set();
  for (const word of String(text).toLowerCase().match(/[a-z0-9]+|\p{Script=Han}+/gu) || []) {
    if (/^[a-z0-9]/.test(word) && word.length >= 2) hits.add(word);
    if (!/^[a-z0-9]/.test(word)) {
      const letters = Array.from(word);
      for (let i = 0; i < letters.length - 1; i++) hits.add(letters.slice(i, i + 2).join(''));
      if (letters.length === 1) hits.add(letters[0]);
    }
  }
  return [...hits];
}

export function normalizeSettings(input = {}) {
  return {
    title: clean(input.title, 100) || '自动剪辑成片',
    product: clean(input.product, 100),
    selling: clean(input.selling, 2000),
    script: clean(input.script, 12000),
    duration: finite(input.duration, 30, 3, 180),
    ratio: Object.hasOwn(RATIOS, input.ratio) ? input.ratio : '9:16',
    style: Object.hasOwn(STYLES, input.style) ? input.style : 'douyin',
    pace: finite(input.pace, 1, 0.6, 1.6),
    output: clean(input.output, 1024),
    library: clean(input.library, 1024),
    quality: input.quality === 'draft' ? 'draft' : 'full',
    music: clean(input.music, 2048),
    voice: clean(input.voice, 2048),
    highlight: clean(input.highlight, 500),
    footer: clean(input.footer, 200),
    colorGrade: input.colorGrade !== false,
    sourceAudio: input.sourceAudio === true,
    textOn: input.textOn !== false,
    exportDraft: input.exportDraft === true,
    musicLevel: finite(input.musicLevel, 18, 0, 100),
  };
}

function detectRole(text, index, total) {
  const t = String(text);
  let best = null;
  let score = 0;
  for (const [role, words] of Object.entries(ROLE_WORDS)) {
    let hit = 0;
    for (const w of words) if (t.includes(w)) hit += 1;
    if (hit > score) { score = hit; best = role; }
  }
  if (best) return best;
  if (index === 0) return 'hook';
  if (index >= total - 1) return 'close';
  if (index / total < 0.25) return 'product';
  if (index / total < 0.55) return 'detail';
  if (index / total < 0.85) return 'use';
  return 'close';
}

/**
 * Split Chinese copy by commas/clauses into 1–2 shots per clause.
 */
export function splitScript(script, setup) {
  const raw = String(script || '').replace(/\r\n/g, '\n').trim();
  if (!raw) throw new Error('文案为空，无法拆镜。');

  const clauses = raw
    .split(/(?<=[，,。！？；;\n])/)
    .map((s) => s.trim())
    .filter(Boolean);

  const style = STYLES[setup.style];
  const targetShot = style.shot / setup.pace;
  const scenes = [];

  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i].replace(/[，,。！？；;]+$/g, '').trim();
    if (!clause) continue;
    const chars = Array.from(clause.replace(/\s/g, '')).length;
    const needTwo = chars >= 18 || /[、／/]/.test(clause);
    const parts = needTwo
      ? (() => {
          const mid = Math.ceil(Array.from(clause).length / 2);
          const arr = Array.from(clause);
          let cut = mid;
          for (let k = mid; k < arr.length - 2; k++) {
            if ('的了和与及并就都还'.includes(arr[k])) { cut = k + 1; break; }
          }
          return [arr.slice(0, cut).join(''), arr.slice(cut).join('')].filter((s) => s.trim());
        })()
      : [clause];

    for (const part of parts) {
      scenes.push({
        id: randomUUID().slice(0, 8),
        caption: part.trim(),
        role: null,
        selling: setup.selling,
      });
    }
  }

  const total = scenes.length;
  for (let i = 0; i < total; i++) {
    scenes[i].role = detectRole(scenes[i].caption, i, total);
  }

  // distribute duration frames
  const totalFrames = Math.round(setup.duration * FPS);
  const base = Math.max(12, Math.round(targetShot * FPS));
  let allocated = 0;
  for (let i = 0; i < scenes.length; i++) {
    const weight = Math.max(1, Array.from(scenes[i].caption).length / 8);
    scenes[i]._weight = weight;
  }
  const weightSum = scenes.reduce((a, s) => a + s._weight, 0);
  for (let i = 0; i < scenes.length; i++) {
    let frames = Math.round((scenes[i]._weight / weightSum) * totalFrames);
    frames = Math.max(Math.min(frames, Math.round(base * 1.8)), Math.round(base * 0.55));
    scenes[i].frames = frames;
    allocated += frames;
    delete scenes[i]._weight;
  }
  // fix drift
  let drift = totalFrames - allocated;
  let idx = 0;
  while (drift !== 0 && scenes.length) {
    const step = drift > 0 ? 1 : -1;
    scenes[idx % scenes.length].frames = Math.max(8, scenes[idx % scenes.length].frames + step);
    drift -= step;
    idx += 1;
    if (idx > scenes.length * 40) break;
  }

  return scenes;
}

function scoreAsset(scene, setup, asset, usedCount) {
  const context = `${scene.caption} ${scene.selling || ''} ${setup.product || ''}`;
  const terms = tokens(context);
  const tags = (asset.tags || []).map(normal).filter(Boolean);
  const filename = normal(asset.name.replace(/\.[^.]+$/, ''));
  const folder = normal((asset.relative || '').split(/[\\/]/).slice(0, -1).join(' '));
  const blob = `${filename} ${folder} ${tags.join(' ')}`;

  let score = 0;
  if (asset.category === scene.role) score += 8;
  else if (
    (scene.role === 'detail' && asset.category === 'product') ||
    (scene.role === 'product' && asset.category === 'detail') ||
    (scene.role === 'use' && asset.category === 'detail')
  ) score += 3;

  for (const t of terms) {
    if (!t) continue;
    if (filename.includes(t)) score += 4;
    if (folder.includes(t)) score += 3;
    if (tags.some((tag) => tag.includes(t) || t.includes(tag))) score += 3;
  }

  if (setup.product) {
    const p = normal(setup.product);
    if (p && blob.includes(p)) score += 6;
  }

  // prefer video slightly
  if (asset.type === 'video') score += 1;
  // prefer reasonable duration
  if (asset.type === 'video' && asset.duration >= scene.frames / FPS) score += 2;
  // penalize reuse
  score -= usedCount * 5;
  if (asset.error) score -= 100;
  return score;
}

/**
 * Match footage for each scene. No duplicate clip reuse preferred (hard avoid same clip twice unless pool exhausted).
 */
export function matchShots(scenes, setup, assets) {
  const pool = assets.filter((a) => !a.disabled && !a.error && ['video', 'image'].includes(a.type));
  const used = new Map();
  const timeline = [];
  const alerts = [];

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const ranked = pool
      .map((asset) => ({
        asset,
        score: scoreAsset(scene, setup, asset, used.get(asset.path) || 0),
      }))
      .sort((a, b) => b.score - a.score);

    // prefer unused
    let pick = ranked.find((r) => (used.get(r.asset.path) || 0) === 0 && r.score >= 4);
    if (!pick) pick = ranked.find((r) => r.score >= 2);
    if (!pick) pick = ranked[0];

    const asset = pick?.asset || null;
    const score = pick?.score ?? 0;
    const durationSec = round(scene.frames / FPS, 3);
    const sourceIn = 0;
    let speed = 1;
    if (asset?.type === 'video' && asset.duration > 0 && asset.duration < durationSec - 0.05) {
      // will use optical flow / freeze later; mark needStretch
    }

    const entry = {
      index: i + 1,
      id: scene.id,
      caption: scene.caption,
      role: scene.role,
      roleLabel: ROLE_LABEL[scene.role] || scene.role,
      frames: scene.frames,
      duration: durationSec,
      speed,
      fit: 'cover',
      transition: STYLES[setup.style].transition,
      transitionFrames: STYLES[setup.style].frames,
      sourceIn,
      asset: asset?.path || null,
      assetName: asset?.name || null,
      assetType: asset?.type || null,
      score: round(score, 2),
      needStretch: Boolean(asset?.type === 'video' && asset.duration > 0 && asset.duration + 0.05 < durationSec),
    };
    timeline.push(entry);

    if (!asset) {
      alerts.push({ kind: 'missing', shot: entry.index, message: `镜头 ${entry.index} 缺少「${ROLE_LABEL[scene.role]}」素材：${scene.caption}` });
    } else if (score < 6) {
      alerts.push({ kind: 'weak', shot: entry.index, message: `镜头 ${entry.index} 匹配偏弱（${score}）：${asset.name}` });
    }
    if (asset) used.set(asset.path, (used.get(asset.path) || 0) + 1);
  }

  // hard-unique pass: if duplicates and unused alternatives exist, swap
  const seen = new Set();
  for (const entry of timeline) {
    if (!entry.asset) continue;
    if (!seen.has(entry.asset)) {
      seen.add(entry.asset);
      continue;
    }
    const scene = { caption: entry.caption, role: entry.role, selling: setup.selling, frames: entry.frames };
    const alt = pool
      .filter((a) => !seen.has(a.path))
      .map((asset) => ({ asset, score: scoreAsset(scene, setup, asset, 0) }))
      .sort((a, b) => b.score - a.score)[0];
    if (alt && alt.score >= 2) {
      entry.asset = alt.asset.path;
      entry.assetName = alt.asset.name;
      entry.assetType = alt.asset.type;
      entry.score = round(alt.score, 2);
      entry.needStretch = Boolean(alt.asset.type === 'video' && alt.asset.duration > 0 && alt.asset.duration + 0.05 < entry.duration);
      seen.add(alt.asset.path);
      alerts.push({ kind: 'info', shot: entry.index, message: `镜头 ${entry.index} 已换未使用素材以避免复用：${alt.asset.name}` });
    } else {
      alerts.push({ kind: 'weak', shot: entry.index, message: `镜头 ${entry.index} 素材复用：${entry.assetName}` });
    }
  }

  const totalFrames = timeline.reduce((a, s) => a + s.frames, 0);
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    setup,
    duration: round(totalFrames / FPS, 3),
    frames: totalFrames,
    fps: FPS,
    timeline,
    alerts,
  };
}

export async function planProject(setupInput, assets, cutPath) {
  const setup = normalizeSettings(setupInput);
  const scenes = splitScript(setup.script, setup);
  const cut = matchShots(scenes, setup, assets);
  if (cutPath) await atomicJson(cutPath, cut);
  return cut;
}
