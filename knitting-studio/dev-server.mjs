#!/usr/bin/env node
/**
 * Локальный dev-сервер «Вязального Конструктора» на Node.js (без необходимости установки Go).
 * Предназначен для Live Preview в среде разработки и тестирования UI/API.
 * Для финального Windows EXE используется Go-сервер из cmd/knitting-studio/main.go.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, 'internal', 'server', 'web');
const DATA_DIR = process.env.KNITTING_DATA_DIR || path.join(os.tmpdir(), 'knitting-studio-dev-projects');
const PORT = Number(process.env.PORT || 8095);
const HOST = process.env.HOST || '0.0.0.0';

fs.mkdirSync(DATA_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8'
};

const safeId = id => /^[a-zA-Z0-9_-]{1,64}$/.test(id);

function sendJson(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, {
      status: 'ok',
      app: 'KnittingStudio',
      version: '1.0.0-dev',
      desktopMode: false
    });
  }

  if (urlPath === '/api/projects' && req.method === 'GET') {
    const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.knitproj.json'));
    const projects = files.map(f => {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
        return {
          id: parsed.id,
          title: parsed.title,
          width: parsed.width,
          height: parsed.height,
          colorCount: parsed.colorCount,
          updatedAt: parsed.updatedAt,
          preview: parsed.preview
        };
      } catch {
        return null;
      }
    }).filter(Boolean).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    return sendJson(res, 200, { projects });
  }

  if (urlPath === '/api/projects' && req.method === 'POST') {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    try {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const id = payload.id && safeId(payload.id) ? payload.id : `proj-${Date.now()}`;
      const record = {
        ...payload,
        id,
        title: (payload.title || 'Без названия').trim(),
        updatedAt: new Date().toISOString()
      };
      fs.writeFileSync(path.join(DATA_DIR, `${id}.knitproj.json`), JSON.stringify(record, null, 2));
      return sendJson(res, 200, {
        id: record.id,
        title: record.title,
        width: record.width,
        height: record.height,
        colorCount: record.colorCount,
        updatedAt: record.updatedAt,
        preview: record.preview
      });
    } catch (e) {
      return sendJson(res, 400, { error: String(e) });
    }
  }

  if (urlPath.startsWith('/api/projects/')) {
    const id = decodeURIComponent(urlPath.slice('/api/projects/'.length));
    if (!safeId(id)) return sendJson(res, 400, { error: 'invalid project id' });
    const file = path.join(DATA_DIR, `${id}.knitproj.json`);
    if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'not found' });
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method === 'DELETE') {
      fs.unlinkSync(file);
      return sendJson(res, 200, { deleted: id });
    }
  }

  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const safePath = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(WEB_DIR, safePath);
  if (!fullPath.startsWith(WEB_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const ext = path.extname(fullPath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store'
  });
  fs.createReadStream(fullPath).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`Knitting Studio dev server listening on http://${HOST}:${PORT}`);
});
