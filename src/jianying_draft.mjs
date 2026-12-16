/**
 * Optional CapCut / Jianying draft JSON exporter (draft-only on Linux).
 * Compatible field layout loosely follows pyJianYingDraft (Apache-2.0).
 * Linux cannot drive JianyingPro.exe — this only writes draft_content.json
 * for you to open/edit on a Windows/Mac machine that has CapCut/Jianying.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { FPS, RATIOS } from './utils.mjs';

const hex = () => randomUUID().replace(/-/g, '');
const micro = (seconds) => Math.round(Number(seconds) * 1_000_000);

export async function exportJianyingDraft(cut, assets, draftDir) {
  const setup = cut.setup;
  const [w, h] = RATIOS[setup.ratio] || RATIOS['9:16'];
  await mkdir(draftDir, { recursive: true });

  const byPath = new Map((assets || []).map((a) => [a.path, a]));
  const materials = { videos: [], audios: [], texts: [], speeds: [] };
  const videoTrack = { type: 'video', segments: [] };
  const textTrack = { type: 'text', segments: [] };

  let cursor = 0;
  for (const shot of cut.timeline) {
    const asset = shot.asset ? byPath.get(shot.asset) : null;
    const durationUs = micro(shot.duration);
    const startUs = cursor;
    cursor += durationUs;

    if (asset) {
      const id = hex();
      materials.videos.push({
        id,
        path: asset.path,
        name: asset.name,
        type: asset.type === 'image' ? 'photo' : 'video',
        width: asset.width || w,
        height: asset.height || h,
        duration: micro(asset.type === 'image' ? shot.duration : asset.duration || shot.duration),
      });
      videoTrack.segments.push({
        id: hex(),
        material_id: id,
        target_timerange: { start: startUs, duration: durationUs },
        source_timerange: { start: micro(shot.sourceIn || 0), duration: durationUs },
        speed: shot.speed || 1,
      });
    }

    if (setup.textOn !== false && shot.caption) {
      const tid = hex();
      materials.texts.push({
        id: tid,
        content: shot.caption,
        type: 'text',
      });
      textTrack.segments.push({
        id: hex(),
        material_id: tid,
        target_timerange: { start: startUs, duration: durationUs },
      });
    }
  }

  const draft = {
    id: hex(),
    name: setup.title || 'auto-video-editor-draft',
    fps: FPS,
    canvas: { width: w, height: h, ratio: setup.ratio },
    duration: micro(cut.duration),
    materials,
    tracks: [videoTrack, textTrack],
    meta: {
      generator: 'auto-video-editor',
      note: 'Linux draft-only. Open on Windows/Mac Jianying/CapCut to polish voice/music/export.',
      createdAt: new Date().toISOString(),
      compatible_hint: 'pyJianYingDraft-style fields; may need adapter for exact Jianying version.',
    },
  };

  const file = path.join(draftDir, 'draft_content.json');
  await writeFile(file, JSON.stringify(draft, null, 2), 'utf8');
  await writeFile(
    path.join(draftDir, 'README_DRAFT.txt'),
    [
      '这是 Linux 方案 A 导出的剪映/CapCut 草稿 JSON（仅草稿，不能在本机直接驱动剪映导出）。',
      '请拷到装有剪映专业版的 Windows/Mac，按你的版本适配导入或二次精修。',
      '字段布局参考 pyJianYingDraft (Apache-2.0): https://github.com/GuanYixuan/pyJianYingDraft',
      '',
    ].join('\n'),
    'utf8',
  );
  return file;
}
