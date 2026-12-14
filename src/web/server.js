#!/usr/bin/env node
// SprintPilot in the browser.
//
//   npm run web            (or: node src/web/server.js)
//
// A small local server with no dependencies: it serves the same screens the
// desktop app shows and makes the calls to Azure DevOps on their behalf, using
// the same backend.js as the desktop app. It listens on this computer only
// (127.0.0.1); the access token stays on the server side and never reaches
// the browser.
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const MAX_BODY = 48 * 1024 * 1024;
const API_METHODS = new Set(['getSettings', 'saveSettings', 'setPat', 'checkAzCli', 'adoRequest', 'cacheGet', 'cacheSet', 'appInfo']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function parseArgs(argv) {
  const out = { port: Number(process.env.SPRINTPILOT_PORT) || 4173, open: true, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--no-open') out.open = false;
    else if (a === '--port' || a === '-p') out.port = Number(argv[++i]);
    else if (a.startsWith('--port=')) out.port = Number(a.slice(7));
    else {
      console.error(`Unknown option: ${a}`);
      out.help = true;
    }
  }
  return out;
}

/**
 * Company networks often inspect HTTPS traffic and route it through a proxy.
 * Node ignores both by default, so restart once with the switches that make it
 * trust the certificates the operating system trusts and honour HTTPS_PROXY,
 * when this Node version has them.
 */
function relaunchForCompanyNetwork() {
  if (process.env.SPRINTPILOT_RELAUNCHED) return false;
  const allowed = process.allowedNodeEnvironmentFlags;
  const have = new Set(process.execArgv);
  const flags = [];
  if (allowed.has('--use-system-ca') && !have.has('--use-system-ca')) flags.push('--use-system-ca');
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (proxy && allowed.has('--use-env-proxy') && !have.has('--use-env-proxy')) {
    flags.push('--use-env-proxy');
    if (allowed.has('--disable-warning')) flags.push('--disable-warning=UNDICI-EHPA'); // Node's own "experimental" notice
  }
  if (!flags.length) return false;
  const child = spawn(process.execPath, [...process.execArgv, ...flags, ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, SPRINTPILOT_RELAUNCHED: '1' } });
  child.on('exit', (code) => process.exit(code ?? 0));
  child.on('error', () => start());
  // Ctrl+C reaches the child directly; stay alive until it has saved and exited.
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  return true;
}

function dataDir() {
  if (process.env.SPRINTPILOT_DATA) return process.env.SPRINTPILOT_DATA;
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'SprintPilot Web');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'SprintPilot Web');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'sprintpilot-web');
}

function openBrowser(url) {
  try {
    const opts = { detached: true, stdio: 'ignore', windowsHide: true };
    const child = process.platform === 'win32' ? spawn('cmd', ['/c', 'start', '""', url], opts) : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], opts);
    child.on('error', () => {});
    child.unref();
  } catch {
    /* the address is printed; opening it is a convenience */
  }
}

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...extra });
  res.end(body);
}

const sendJson = (res, status, data) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(data));

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Request too large.'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sameToken(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function start() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !Number.isInteger(args.port) || args.port < 1 || args.port > 65535) {
    console.log('Usage: node src/web/server.js [--port 4173] [--no-open]\n\n  --port N    port to listen on (default 4173, or SPRINTPILOT_PORT)\n  --no-open   do not open the browser\n\nSet SPRINTPILOT_PAT to supply the access token from the environment instead of saving it.\nSet SPRINTPILOT_ALLOW_HTTP=1 only to send the token to an http:// server on a trusted network.');
    process.exit(args.help ? 0 : 1);
  }
  if (typeof fetch !== 'function') {
    console.error(`SprintPilot needs Node.js 20 or newer. This is ${process.version}.`);
    process.exit(1);
  }

  const { createBackend } = require('../main/backend.js');
  const { platformSecret } = require('./secret.js');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const dir = dataDir();
  const backend = createBackend({
    dataDir: dir,
    fetchImpl: (url, init) => fetch(url, init),
    secret: platformSecret(),
    info: { version: pkg.version, platform: process.platform, mode: 'web', node: process.version },
  });

  const { port } = args;
  const csrf = crypto.randomBytes(32).toString('hex');
  // Only this computer, and only this page, may talk to the server.
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  const fromThisPage = (req) => {
    const origin = req.headers.origin;
    if (origin && !origins.has(origin)) return false;
    const site = req.headers['sec-fetch-site'];
    return !site || site === 'same-origin' || site === 'none';
  };

  async function handleApi(req, res, url) {
    if (!fromThisPage(req)) return sendJson(res, 403, { ok: false, error: 'Blocked: this request did not come from the SprintPilot page.' });
    if (url.pathname === '/api/session' && req.method === 'GET') {
      return sendJson(res, 200, { csrf, mode: 'web', version: pkg.version, platform: process.platform });
    }
    if (url.pathname === '/api/call' && req.method === 'POST') {
      if (!sameToken(req.headers['x-sprintpilot-token'], csrf)) return sendJson(res, 403, { ok: false, error: 'Session expired. Reload the page.', code: 'session' });
      let call;
      try {
        call = JSON.parse(await readBody(req));
      } catch (e) {
        return sendJson(res, e.status || 400, { ok: false, error: e.status ? e.message : 'Bad request.' });
      }
      if (!call || !API_METHODS.has(call.method)) return sendJson(res, 400, { ok: false, error: 'Unknown request.' });
      try {
        const value = await backend.api[call.method](...(Array.isArray(call.args) ? call.args : []));
        return sendJson(res, 200, { ok: true, value: value ?? null });
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: e.message || String(e) });
      }
    }
    return sendJson(res, 404, { ok: false, error: 'Not found.' });
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'Method not allowed');
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, 'text/plain', 'Bad request');
    }
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(RENDERER_DIR, rel));
    if (!file.startsWith(RENDERER_DIR + path.sep)) return send(res, 404, 'text/plain', 'Not found');
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) return send(res, 404, 'text/plain', 'Not found');
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': CSP,
      });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file).pipe(res);
    });
    return undefined;
  }

  const server = http.createServer((req, res) => {
    const host = String(req.headers.host || '').toLowerCase();
    if (!hosts.has(host)) return send(res, 403, 'text/plain', 'Forbidden');
    let url;
    try {
      url = new URL(req.url, `http://${host}`);
    } catch {
      return send(res, 400, 'text/plain', 'Bad request');
    }
    if (url.pathname.startsWith('/api/')) {
      return handleApi(req, res, url).catch((e) => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: e.message || 'Server error.' });
      });
    }
    return serveStatic(req, res, url);
  });

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. SprintPilot may already be running at http://127.0.0.1:${port}. To use another port: npm run web -- --port 4180`);
    else console.error(`Could not start: ${e.message}`);
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    const address = `http://127.0.0.1:${port}`;
    console.log(`\n  SprintPilot is running at ${address}\n  Settings are kept in ${dir}\n  ${process.env.SPRINTPILOT_PAT || process.env.AZURE_DEVOPS_EXT_PAT ? 'Using the access token from the environment.\n  ' : ''}Press Ctrl+C to stop.\n`);
    if (args.open) openBrowser(address);
  });

  const stop = () => {
    backend.flush();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (!relaunchForCompanyNetwork()) start();
