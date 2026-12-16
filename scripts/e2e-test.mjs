#!/usr/bin/env node
/**
 * End-to-end test: synthesize 6 clips → index → plan → FFmpeg concat render → ffprobe QC → preview frames
 */
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildIndex } from '../src/indexer.mjs';
import { planProject } from '../src/planner.mjs';
import { renderWithConcat } from '../src/renderer.mjs';
import { run, which, exists, ROOT } from '../src/utils.mjs';

const footage = '/tmp/auto-editor-test-footage';
const outDir = '/tmp/auto-editor-test-out';
const previewDir = '/workspace/auto-video-editor-test-preview';

const SCRIPT = [
  '别再为桌面杂乱发愁，',
  '这款收纳盒外观简洁好摆放，',
  '拉开就能看到分层设计细节，',
  '通勤出差随身带也很方便，',
  '实测一天收纳效率明显提升，',
  '今天点击下单还包邮到家。',
].join('');

async function makeClip(ffmpeg, file, { color, label, seconds, size }) {
  await run(ffmpeg, [
    '-hide_banner', '-nostdin', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${seconds}:r=30`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=' + seconds,
    '-vf', `drawtext=text='${label}':fontcolor=white:fontsize=42:x=(w-text_w)/2:y=(h-text_h)/2`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    file,
  ]);
}

async function main() {
  const ffmpeg = await which('ffmpeg');
  const ffprobe = await which('ffprobe');

  await rm(footage, { recursive: true, force: true });
  await rm(outDir, { recursive: true, force: true });
  await mkdir(path.join(footage, 'hook'), { recursive: true });
  await mkdir(path.join(footage, 'product'), { recursive: true });
  await mkdir(path.join(footage, 'detail'), { recursive: true });
  await mkdir(path.join(footage, 'use'), { recursive: true });
  await mkdir(path.join(footage, 'close'), { recursive: true });
  await mkdir(outDir, { recursive: true });
  await mkdir(previewDir, { recursive: true });

  console.log('生成测试素材…');
  await makeClip(ffmpeg, path.join(footage, 'hook', '开场痛点_杂乱桌面.mp4'), {
    color: '0x3a1d1d', label: 'HOOK messy desk', seconds: 4, size: '1280x720',
  });
  await makeClip(ffmpeg, path.join(footage, 'product', '产品展示_收纳盒外观.mp4'), {
    color: '0x1d3a5c', label: 'PRODUCT box', seconds: 5, size: '1080x1920',
  });
  await makeClip(ffmpeg, path.join(footage, 'detail', '细节特写_分层设计.mp4'), {
    color: '0x1d5c3a', label: 'DETAIL layers', seconds: 3.5, size: '720x1280',
  });
  await makeClip(ffmpeg, path.join(footage, 'use', '使用演示_通勤收纳.mp4'), {
    color: '0x5c3a1d', label: 'USE commute', seconds: 4.5, size: '1920x1080',
  });
  await makeClip(ffmpeg, path.join(footage, 'use', '实测效果_效率提升.mp4'), {
    color: '0x3a1d5c', label: 'USE result', seconds: 4, size: '1080x1080',
  });
  await makeClip(ffmpeg, path.join(footage, 'close', '结尾行动_下单包邮.mp4'), {
    color: '0x1d5c5c', label: 'CTA order', seconds: 3, size: '720x720',
  });

  // also a silent no-audio clip to exercise silent-audio path
  await run(ffmpeg, [
    '-hide_banner', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x222222:s=640x360:d=2.5:r=24',
    '-vf', "drawtext=text='NO AUDIO':fontcolor=yellow:fontsize=36:x=(w-text_w)/2:y=(h-text_h)/2",
    '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    path.join(footage, 'product', '产品静物_无音轨.mp4'),
  ]);

  const indexPath = path.join(outDir, 'index.json');
  console.log('建索引…');
  const index = await buildIndex(footage, indexPath);
  console.log(`素材 ${index.count} 条`);

  const setup = {
    title: '收纳盒带货测试片',
    product: '收纳盒',
    selling: '分层收纳 通勤便携 包邮',
    script: SCRIPT,
    duration: 18,
    ratio: '9:16',
    style: 'douyin',
    pace: 1,
    highlight: '包邮,分层',
    footer: '效果因人而异 请以实物为准',
    colorGrade: true,
    textOn: true,
    quality: 'full',
    library: footage,
    output: outDir,
  };

  console.log('拆镜选镜…');
  const cut = await planProject(setup, index.assets, path.join(outDir, 'cut.json'));
  console.log(`镜头 ${cut.timeline.length} / ${cut.duration}s`);
  for (const s of cut.timeline) {
    console.log(`  #${s.index} [${s.role}] ${s.duration}s ← ${s.assetName || 'MISSING'} (score=${s.score})`);
  }

  console.log('FFmpeg concat 渲染…');
  const result = await renderWithConcat(cut, index.assets, outDir, {
    keepTemp: false,
    onProgress: (m) => console.log(' ', m),
  });

  // verify concat_list used
  if (!(await exists(result.concatListPath))) throw new Error('缺少 concat_list.txt');
  const list = await (await import('node:fs/promises')).readFile(result.concatListPath, 'utf8');
  if (!list.includes('file ')) throw new Error('concat_list.txt 内容异常');

  const qc = result.qc;
  console.log('QC', qc);
  const checks = [
    [qc.width === 1080, `width=${qc.width}`],
    [qc.height === 1920, `height=${qc.height}`],
    [Math.abs(qc.fps - 30) < 0.1, `fps=${qc.fps}`],
    [Boolean(qc.videoCodec), `video=${qc.videoCodec}`],
    [Boolean(qc.audioCodec), `audio=${qc.audioCodec}`],
    [qc.duration > 10 && qc.duration < 30, `duration=${qc.duration}`],
    [qc.sizeBytes > 50_000, `size=${qc.sizeBytes}`],
    [qc.ok === true, 'ok flag'],
  ];
  const failed = checks.filter(([ok]) => !ok);
  if (failed.length) {
    throw new Error('QC 未通过: ' + failed.map(([, m]) => m).join('; '));
  }

  // preview frames: start / mid / end
  const t1 = 0.3;
  const t2 = Math.max(0.5, qc.duration / 2);
  const t3 = Math.max(0.5, qc.duration - 0.4);
  for (const [i, t] of [[1, t1], [2, t2], [3, t3]]) {
    const frame = path.join(previewDir, `frame_${i}.png`);
    await run(ffmpeg, [
      '-hide_banner', '-nostdin', '-y',
      '-ss', String(t),
      '-i', result.finalPath,
      '-frames:v', '1',
      frame,
    ]);
    console.log('预览帧', frame);
  }

  await writeFile(
    path.join(outDir, 'TEST_REPORT.json'),
    JSON.stringify({
      ok: true,
      concatListPath: result.concatListPath,
      finalPath: result.finalPath,
      qc,
      previewDir,
      script: SCRIPT,
      shots: cut.timeline.length,
      alerts: cut.alerts,
    }, null, 2),
    'utf8',
  );

  console.log('\nE2E OK');
  console.log('成片:', result.finalPath);
  console.log('concat:', result.concatListPath);
  console.log('预览:', previewDir);
}

main().catch((err) => {
  console.error('E2E 失败:', err.message || err);
  process.exit(1);
});
