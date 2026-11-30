'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { routes, matchPath, handlers } = require('./src/api');
const { getUserByToken, tokenFromRequest } = require('./src/auth');
const { getSetting } = require('./src/db');

const PORT = Number(process.env.PORT || 4310);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 4_000_000) { req.destroy(); return; }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA fallback
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, index) => {
        if (e2) { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(index);
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/api/health') return sendJson(res, 200, { ok: true, service: 'school-result-management-system' });

  if (pathname.startsWith('/api/')) {
    for (const [method, pattern, roles, handlerName] of routes) {
      const params = matchPath(pattern, pathname);
      if (params === null || method !== req.method) continue;

      const query = Object.fromEntries(url.searchParams.entries());
      const token = tokenFromRequest(req);
      const user = getUserByToken(token);

      if (roles) {
        if (!user) return sendJson(res, 401, { error: 'Not authenticated. Please log in.' });
        if (!roles.includes(user.role)) return sendJson(res, 403, { error: 'You are not allowed to perform this action.' });
      }

      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
      res.json = (status, data) => sendJson(res, status, data);
      const ctx = { params, query, body, user, token, req };
      try {
        await handlers[handlerName](req, res, ctx);
      } catch (err) {
        console.error(`[api] ${req.method} ${pathname} ->`, err);
        if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error.' });
      }
      return;
    }
    return sendJson(res, 404, { error: 'Endpoint not found.' });
  }

  return serveStatic(req, res, pathname);
});

server.listen(PORT, HOST, () => {
  const school = getSetting('school_name', 'School');
  const session = getSetting('session', '-');
  console.log('');
  console.log(`  ${school} - Result Management System`);
  console.log(`  Running at  http://localhost:${PORT}`);
  console.log(`  Session     ${session}`);
  console.log('');
  console.log('  Logins:  admin / admin123  |  adaeze.okafor / teacher123  |  UMC/2025/001 / UMC/2025/001');
  console.log('');
});
