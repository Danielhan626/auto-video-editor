#!/usr/bin/env node
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { buildIndex, loadIndex } from './indexer.mjs';
import { planProject } from './planner.mjs';
import { renderWithConcat } from './renderer.mjs';
import { exportJianyingDraft } from './jianying_draft.mjs';
import { nowStamp, ROOT } from './utils.mjs';

function usage() {
  console.log(`用法:
  node src/cli.mjs index  --library <素材目录> [--index <index.json>]
  node src/cli.mjs plan   --library <素材目录> --script <文案或文件> [选项]
  node src/cli.mjs render --cut <cut.json> --index <index.json> --output <输出目录>
  node src/cli.mjs run    --library <素材目录> --script <文案或文件> --output <输出目录> [选项]

常用选项:
  --title --product --selling --duration --ratio --style --pace
  --highlight <关键词,逗号分隔>  --footer <底部合规字>
  --voice <配音文件>  --music <BGM>  --music-level 18
  --export-draft  --draft-quality  --no-color  --source-audio  --no-text
  --keep-temp
`);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) args[key] = true;
      else { args[key] = next; i += 1; }
    } else args._.push(a);
  }
  return args;
}

async function readScript(value) {
  if (!value) return '';
  if (value.includes('\n') || value.length > 240) return value;
  try {
    const { readFile } = await import('node:fs/promises');
    const st = await import('node:fs/promises').then((m) => m.stat(value)).catch(() => null);
    if (st?.isFile()) return await (await import('node:fs/promises')).readFile(value, 'utf8');
  } catch { /* treat as literal */ }
  return value;
}

function setupFromArgs(args, script) {
  return {
    title: args.title,
    product: args.product,
    selling: args.selling,
    script,
    duration: args.duration ? Number(args.duration) : undefined,
    ratio: args.ratio,
    style: args.style,
    pace: args.pace ? Number(args.pace) : undefined,
    highlight: args.highlight,
    footer: args.footer,
    voice: args.voice,
    music: args.music,
    musicLevel: args['music-level'] ? Number(args['music-level']) : undefined,
    colorGrade: args['no-color'] ? false : true,
    sourceAudio: Boolean(args['source-audio']),
    textOn: args['no-text'] ? false : true,
    exportDraft: Boolean(args['export-draft']),
    quality: args['draft-quality'] ? 'draft' : 'full',
    library: args.library,
    output: args.output,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args._[0]) { usage(); process.exit(args.help ? 0 : 1); }
  const cmd = args._[0];

  if (cmd === 'index') {
    if (!args.library) throw new Error('需要 --library');
    const indexPath = path.resolve(args.index || path.join(args.library, 'index.json'));
    console.log(`扫描素材: ${args.library}`);
    const index = await buildIndex(args.library, indexPath, {
      onProgress: (n, total, name) => {
        if (n % 5 === 0 || n === total) process.stdout.write(`\r索引 ${n}/${total} ${name.slice(0, 40)}   `);
      },
    });
    console.log(`\n完成: ${index.count} 条 → ${indexPath}`);
    return;
  }

  if (cmd === 'plan' || cmd === 'run') {
    if (!args.library) throw new Error('需要 --library');
    const script = await readScript(args.script);
    if (!script) throw new Error('需要 --script');
    const indexPath = path.resolve(args.index || path.join(args.library, 'index.json'));
    let index;
    try { index = await loadIndex(indexPath); }
    catch {
      console.log('无索引，先扫描…');
      index = await buildIndex(args.library, indexPath);
    }
    const outDir = path.resolve(args.output || path.join(ROOT, 'output', nowStamp()));
    await mkdir(outDir, { recursive: true });
    const setup = setupFromArgs(args, script);
    setup.output = outDir;
    setup.library = path.resolve(args.library);
    const cutPath = path.join(outDir, 'cut.json');
    console.log('拆镜 & 选镜…');
    const cut = await planProject(setup, index.assets, cutPath);
    console.log(`时间线 ${cut.timeline.length} 镜 / ${cut.duration}s，告警 ${cut.alerts.length} 条`);
    for (const a of cut.alerts.slice(0, 12)) console.log(`  [${a.kind}] ${a.message}`);

    if (cmd === 'plan') {
      console.log(`已写 ${cutPath}`);
      return;
    }

    console.log('FFmpeg concat 渲染…');
    const result = await renderWithConcat(cut, index.assets, outDir, {
      keepTemp: Boolean(args['keep-temp']),
      onProgress: (msg) => console.log(`  ${msg}`),
    });
    if (setup.exportDraft) {
      const draftFile = await exportJianyingDraft(cut, index.assets, path.join(outDir, 'jianying_draft'));
      console.log(`草稿 JSON: ${draftFile}`);
    }
    console.log('成片:', result.finalPath);
    console.log('QC:', JSON.stringify(result.qc, null, 2));
    return;
  }

  if (cmd === 'render') {
    if (!args.cut || !args.index || !args.output) throw new Error('需要 --cut --index --output');
    const { readJson } = await import('./utils.mjs');
    const cut = await readJson(path.resolve(args.cut));
    const index = await loadIndex(path.resolve(args.index));
    const outDir = path.resolve(args.output);
    const result = await renderWithConcat(cut, index.assets, outDir, {
      keepTemp: Boolean(args['keep-temp']),
      onProgress: (msg) => console.log(`  ${msg}`),
    });
    console.log('成片:', result.finalPath);
    console.log('QC:', JSON.stringify(result.qc, null, 2));
    return;
  }

  usage();
  process.exit(1);
}

main().catch((err) => {
  console.error('失败:', err.message || err);
  process.exit(1);
});
