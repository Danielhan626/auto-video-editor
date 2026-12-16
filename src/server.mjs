#!/usr/bin/env node
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, loadIndex } from './indexer.mjs';
import { planProject } from './planner.mjs';
import { renderWithConcat } from './renderer.mjs';
import { exportJianyingDraft } from './jianying_draft.mjs';
import { nowStamp, ROOT, exists } from './utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(ROOT, 'ui');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 17643);

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
};

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  return JSON.parse(raw);
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body, null, 2);
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
}

async function staticFile(res, filePath) {
  if (!(await exists(filePath))) return send(res, 404, { error: 'not found' });
  const ext = path.extname(filePath).toLowerCase();
  const buf = await readFile(filePath);
  send(res, 200, buf, mime[ext] || 'application/octet-stream');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return staticFile(res, path.join(UI, 'index.html'));
    }
    if (req.method === 'GET' && url.pathname.startsWith('/ui/')) {
      return staticFile(res, path.join(UI, url.pathname.slice(4)));
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return send(res, 200, { ok: true, engine: 'ffmpeg-concat', root: ROOT });
    }
    if (req.method === 'POST' && url.pathname === '/api/index') {
      const body = await readBody(req);
      if (!body.library) return send(res, 400, { error: 'library required' });
      const indexPath = path.resolve(body.index || path.join(body.library, 'index.json'));
      const index = await buildIndex(body.library, indexPath);
      return send(res, 200, { indexPath, count: index.count, root: index.root });
    }
    if (req.method === 'POST' && url.pathname === '/api/run') {
      const body = await readBody(req);
      if (!body.library || !body.script) return send(res, 400, { error: 'library + script required' });
      const indexPath = path.resolve(body.index || path.join(body.library, 'index.json'));
      let index;
      try { index = await loadIndex(indexPath); }
      catch { index = await buildIndex(body.library, indexPath); }
      const outDir = path.resolve(body.output || path.join(ROOT, 'output', nowStamp()));
      await mkdir(outDir, { recursive: true });
      const setup = {
        ...body,
        output: outDir,
        library: path.resolve(body.library),
      };
      const cut = await planProject(setup, index.assets, path.join(outDir, 'cut.json'));
      const result = await renderWithConcat(cut, index.assets, outDir, {
        onProgress: (msg) => console.log('[render]', msg),
      });
      if (body.exportDraft) {
        await exportJianyingDraft(cut, index.assets, path.join(outDir, 'jianying_draft'));
      }
      return send(res, 200, {
        outputDir: outDir,
        finalPath: result.finalPath,
        qc: result.qc,
        alerts: cut.alerts,
        shots: cut.timeline.length,
        duration: cut.duration,
      });
    }
    send(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    send(res, 500, { error: String(err.message || err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`自动剪辑台 http://${HOST}:${PORT}  (FFmpeg concat / 方案 A)`);
});
