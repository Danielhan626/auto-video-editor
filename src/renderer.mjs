import { mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  assTime, atomicJson, escapeFilterPath, exists, FPS, RATIOS, resolveFont,
  round, run, srtTime, stripPunctuation, which,
} from './utils.mjs';
import { STYLES } from './planner.mjs';

function highlightAssText(text, keywords) {
  let out = stripPunctuation(text);
  if (!out) return '';
  out = out.replaceAll('\\', '＼').replaceAll('{', '｛').replaceAll('}', '｝');
  const keys = String(keywords || '')
    .split(/[,，\s]+/)
    .map((k) => k.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (!key || !out.includes(key)) continue;
    out = out.split(key).join(`{\\c&H0000FFFF&}${key}{\\c}`);
  }
  return out;
}

function buildSrt(cues) {
  return cues.map((c, i) => {
    const text = stripPunctuation(c.text);
    return `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${text}\n`;
  }).join('\n');
}

function buildAss(project, cues, w, h, fontName, footer) {
  const style = STYLES[project.setup.style] || STYLES.douyin;
  const size = Math.round(Math.min(w, h) * style.font);
  const outline = Math.max(2, Math.round(size * 0.08));
  const marginV = Math.round(h * style.margin);
  const footerSize = Math.max(22, Math.round(size * 0.55));
  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
    // BorderStyle=1 outline only (no black box). Primary white-ish, outline black.
    `Style: Caption,${fontName},${size},${style.color},&H00000000,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,${outline},0,2,40,40,${marginV},1`,
    `Style: Footer,${fontName},${footerSize},&H00CCCCCC,&H00000000,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,40,40,${Math.round(h * 0.035)},1`,
    '',
    '[Events]',
    'Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text',
  ];
  for (const cue of cues) {
    const content = highlightAssText(cue.text, project.setup.highlight);
    if (!content) continue;
    lines.push(`Dialogue: 0,${assTime(cue.start)},${assTime(cue.end)},Caption,,0,0,0,,${content}`);
  }
  if (footer) {
    const safe = stripPunctuation(footer) || footer;
    const end = project.duration || cues.at(-1)?.end || 1;
    lines.push(`Dialogue: 1,${assTime(0)},${assTime(end)},Footer,,0,0,0,,${safe.replaceAll('{', '｛').replaceAll('}', '｝')}`);
  }
  return `${lines.join('\n')}\n`;
}

function cuesFromTimeline(timeline) {
  let t = 0;
  return timeline.map((shot) => {
    const start = t;
    const end = t + shot.duration;
    t = end;
    return { start: round(start, 3), end: round(end, 3), text: shot.caption };
  });
}

async function normalizeSegment({
  ffmpeg, asset, shot, outFile, w, h, colorGrade, sourceAudio, fps,
}) {
  const duration = shot.duration;
  const hasAsset = asset && !asset.error && await exists(asset.path);
  const eq = colorGrade ? ',eq=contrast=1.05:saturation=1.08:brightness=0.02' : '';
  const scalePad = `scale=${w}:${h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop=${w}:${h},setsar=1,fps=${fps},format=yuv420p${eq}`;

  if (!hasAsset) {
    // placeholder slate
    const label = `shot${shot.index}`.replace(/[^a-zA-Z0-9]/g, '');
    await run(ffmpeg, [
      '-hide_banner', '-nostdin', '-y',
      '-f', 'lavfi', '-i', `color=c=0x1a2332:s=${w}x${h}:d=${duration}:r=${fps}`,
      '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo`,
      '-vf', `drawtext=text='MISSING ${label}':fontcolor=white:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2`,
      '-t', String(duration),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k',
      '-shortest',
      outFile,
    ]);
    return { file: outFile, placeholder: true };
  }

  if (asset.type === 'image') {
    await run(ffmpeg, [
      '-hide_banner', '-nostdin', '-y',
      '-loop', '1', '-i', asset.path,
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
      '-vf', scalePad,
      '-t', String(duration),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k',
      '-shortest',
      outFile,
    ]);
    return { file: outFile, placeholder: false };
  }

  // video
  const srcDur = Number(asset.duration) || 0;
  const sourceIn = Math.max(0, Number(shot.sourceIn) || 0);
  const available = Math.max(0.05, srcDur - sourceIn);
  const needStretch = available + 0.02 < duration;
  const keepSourceAudio = sourceAudio && asset.hasAudio;

  let vf;
  if (needStretch) {
    // optical flow slow-mo to fill target duration, then hard trim
    const factor = duration / available;
    vf = `setpts=${factor.toFixed(6)}*PTS,minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,${scalePad}`;
  } else {
    vf = scalePad;
  }

  const args = [
    '-hide_banner', '-nostdin', '-y',
    '-ss', String(sourceIn),
    '-i', asset.path,
  ];

  if (!keepSourceAudio) {
    args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
  }

  args.push(
    '-vf', vf,
    '-t', String(duration),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
  );

  if (keepSourceAudio) {
    args.push('-af', 'aresample=48000', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k');
  } else {
    args.push('-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k', '-map', '0:v:0', '-map', '1:a:0');
  }
  args.push('-shortest', outFile);

  await run(ffmpeg, args);
  return { file: outFile, placeholder: false, stretched: needStretch };
}

/**
 * Render final MP4 using FFmpeg concat demuxer.
 */
export async function renderWithConcat(cut, assets, outputDir, options = {}) {
  const ffmpeg = options.ffmpeg || await which('ffmpeg');
  const ffprobe = options.ffprobe || await which('ffprobe');
  const setup = cut.setup;
  const [baseW, baseH] = RATIOS[setup.ratio] || RATIOS['9:16'];
  const w = setup.quality === 'draft' ? Math.round(baseW / 3) * 2 : baseW;
  const h = setup.quality === 'draft' ? Math.round(baseH / 3) * 2 : baseH;
  const fontPath = await resolveFont();
  const fontName = fontPath.includes('/') ? path.basename(fontPath).replace(/\..*$/, '') : fontPath;

  await mkdir(outputDir, { recursive: true });
  const temp = path.join(outputDir, '.render-temp');
  await rm(temp, { recursive: true, force: true });
  await mkdir(temp, { recursive: true });

  const byPath = new Map((assets || []).map((a) => [a.path, a]));
  const segmentFiles = [];
  const segmentMeta = [];

  for (const shot of cut.timeline) {
    if (options.onProgress) options.onProgress(`归一化镜头 ${shot.index}/${cut.timeline.length}`);
    const asset = shot.asset ? byPath.get(shot.asset) : null;
    const segPath = path.join(temp, `seg_${String(shot.index).padStart(3, '0')}.mp4`);
    const meta = await normalizeSegment({
      ffmpeg,
      asset,
      shot,
      outFile: segPath,
      w, h,
      colorGrade: setup.colorGrade !== false,
      sourceAudio: setup.sourceAudio === true,
      fps: FPS,
    });
    segmentFiles.push(segPath);
    segmentMeta.push({ ...meta, index: shot.index, duration: shot.duration });
  }

  // concat list — absolute paths; comments document shot→asset mapping
  const concatListPath = path.join(outputDir, 'concat_list.txt');
  const auditLines = cut.timeline.map((shot, i) => {
    const safe = segmentFiles[i].replace(/'/g, "'\\''");
    const meta = '# shot ' + shot.index + ' role=' + shot.role + ' dur=' + shot.duration + 's asset=' + (shot.assetName || 'MISSING');
    return meta + "\n" + "file '" + safe + "'";
  });
  await writeFile(concatListPath, auditLines.join("\n") + "\n", 'utf8');

  if (options.onProgress) options.onProgress('FFmpeg concat 拼接时间线');
  const concatRaw = path.join(temp, 'concat_raw.mp4');
  await run(ffmpeg, [
    '-hide_banner', '-nostdin', '-y',
    '-f', 'concat', '-safe', '0',
    '-i', concatListPath,
    '-c', 'copy',
    concatRaw,
  ]);

  // subtitles
  const cues = cuesFromTimeline(cut.timeline);
  const srtPath = path.join(outputDir, 'subtitles.srt');
  const assPath = path.join(outputDir, 'subtitles.ass');
  await writeFile(srtPath, buildSrt(cues), 'utf8');
  await writeFile(assPath, buildAss(cut, cues, w, h, fontName.includes('Noto') ? 'Noto Sans CJK SC' : fontName, setup.footer), 'utf8');

  if (options.onProgress) options.onProgress('烧录字幕 / 混音');
  const finalPath = path.join(outputDir, '成片.mp4');
  const assEscaped = escapeFilterPath(assPath);
  const fontsDir = fontPath.includes('/') ? escapeFilterPath(path.dirname(fontPath)) : '';

  const filterParts = [];
  // burn ASS
  if (setup.textOn !== false) {
    const fontsOpt = fontsDir ? `:fontsdir=${fontsDir}` : '';
    filterParts.push(`ass='${assEscaped}'${fontsOpt}`);
  }

  const audioInputs = [];
  let inputIndex = 1; // 0 = concatRaw
  const ffmpegArgs = ['-hide_banner', '-nostdin', '-y', '-i', concatRaw];

  if (setup.voice && await exists(setup.voice)) {
    ffmpegArgs.push('-i', setup.voice);
    audioInputs.push({ index: inputIndex++, kind: 'voice' });
  }
  if (setup.music && await exists(setup.music)) {
    ffmpegArgs.push('-i', setup.music);
    audioInputs.push({ index: inputIndex++, kind: 'music' });
  }

  let vf = filterParts.join(',');
  let af = null;
  if (audioInputs.length) {
    // mix: keep concat audio (usually silent) + voice + lowered music
    const musicVol = Math.max(0.02, (Number(setup.musicLevel) || 18) / 100);
    const labels = ['[0:a]'];
    const mixInputs = ['[0:a]'];
    for (const a of audioInputs) {
      if (a.kind === 'voice') {
        labels.push(`[${a.index}:a]volume=1.0[v${a.index}]`);
        mixInputs.push(`[v${a.index}]`);
      } else {
        labels.push(`[${a.index}:a]volume=${musicVol}[m${a.index}]`);
        mixInputs.push(`[m${a.index}]`);
      }
    }
    // Actually build filter_complex
    const prep = [];
    const mixIn = ['[0:a]'];
    for (const a of audioInputs) {
      if (a.kind === 'voice') {
        prep.push(`[${a.index}:a]aresample=48000,volume=1.0[a${a.index}]`);
      } else {
        prep.push(`[${a.index}:a]aresample=48000,volume=${musicVol}[a${a.index}]`);
      }
      mixIn.push(`[a${a.index}]`);
    }
    af = `${prep.join(';')};${mixIn.join('')}amix=inputs=${mixIn.length}:duration=first:dropout_transition=2[aout]`;
  }

  if (vf && af) {
    ffmpegArgs.push('-filter_complex', `[0:v]${vf}[vout];${af}`, '-map', '[vout]', '-map', '[aout]');
  } else if (vf) {
    ffmpegArgs.push('-vf', vf, '-map', '0:v', '-map', '0:a?');
  } else if (af) {
    ffmpegArgs.push('-filter_complex', af, '-map', '0:v', '-map', '[aout]');
  } else {
    ffmpegArgs.push('-map', '0:v', '-map', '0:a?');
  }

  ffmpegArgs.push(
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p',
    '-r', String(FPS),
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '160k',
    '-movflags', '+faststart',
    '-t', String(cut.duration),
    finalPath,
  );

  await run(ffmpeg, ffmpegArgs);

  // probe QC
  const { stdout } = await run(ffprobe, [
    '-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', finalPath,
  ]);
  const probe = JSON.parse(stdout || '{}');
  const vStream = (probe.streams || []).find((s) => s.codec_type === 'video');
  const aStream = (probe.streams || []).find((s) => s.codec_type === 'audio');
  let outFps = 0;
  if (vStream?.avg_frame_rate?.includes('/')) {
    const [a, b] = vStream.avg_frame_rate.split('/').map(Number);
    if (b) outFps = a / b;
  }

  const qc = {
    ok: Boolean(vStream && aStream),
    file: finalPath,
    sizeBytes: Number(probe.format?.size || 0),
    duration: Number(probe.format?.duration || 0),
    width: vStream?.width || 0,
    height: vStream?.height || 0,
    fps: round(outFps, 3),
    videoCodec: vStream?.codec_name || null,
    audioCodec: aStream?.codec_name || null,
    sampleRate: Number(aStream?.sample_rate || 0),
    concatList: concatListPath,
    segments: segmentMeta.length,
    placeholders: segmentMeta.filter((s) => s.placeholder).length,
    stretched: segmentMeta.filter((s) => s.stretched).length,
    expectedDuration: cut.duration,
    expectedSize: `${w}x${h}`,
    expectedFps: FPS,
  };

  const cutOut = path.join(outputDir, 'cut.json');
  await atomicJson(cutOut, cut);
  await atomicJson(path.join(outputDir, 'qc_report.json'), qc);

  // keep concat list; clean heavy temp segments but keep concat_raw optional
  if (!options.keepTemp) {
    await rm(temp, { recursive: true, force: true });
  }

  return {
    outputDir,
    finalPath,
    concatListPath,
    srtPath,
    assPath,
    cutPath: cutOut,
    qc,
  };
}
