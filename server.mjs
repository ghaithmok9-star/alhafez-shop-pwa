import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8080;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.apk': 'application/vnd.android.package-archive'
};

const ALLOWED_TOP = new Set([
  'index.html',
  'apk-auth.html',
  'manifest.json',
  'service-worker.js',
  'firebase-applet-config.json',
  'css',
  'js',
  'icons'
]);

const server = http.createServer((req, res) => {
  const rawUrl = (req.url || '/').split('?')[0];
  let relPath = rawUrl === '/' ? 'index.html' : decodeURIComponent(rawUrl).replace(/^\/+/, '');
  relPath = path.posix.normalize(relPath);

  if (relPath.startsWith('..') || !ALLOWED_TOP.has(relPath.split('/')[0])) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const absPath = path.join(__dirname, relPath);
  if (!absPath.startsWith(__dirname) || !fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(absPath).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    'Cache-Control': ext === '.html' || relPath === 'service-worker.js' ? 'no-cache' : 'public, max-age=3600'
  };
  res.writeHead(200, headers);
  fs.createReadStream(absPath).pipe(res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Al-Hafez Shop PWA listening on port ${PORT}`);
});
