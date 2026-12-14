// Tests for the browser mode: the shared backend, token handling, and the
// local server's rules about who may talk to it. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { createBackend } = require('../src/main/backend.js');
const { dpapiSecret, PROTECT } = require('../src/web/secret.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `sprintpilot-${name}-`));

/** A stand-in for Azure DevOps that only checks the token and echoes what it was asked. */
function fakeAdo(pat) {
  const expected = `Basic ${Buffer.from(`:${pat}`).toString('base64')}`;
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, type: req.headers['content-type'], auth: req.headers.authorization });
      if (req.headers.authorization !== expected) {
        res.writeHead(401);
        return res.end('{}');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ count: 1, value: [{ id: 'p1', name: 'Project One' }], echo: body }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}/org` })));
}

/** A raw request, so headers a browser would never let a page set (Host, Origin) can be forged. */
function raw(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('token encryption helper round-trips and refuses anything it cannot read back', async () => {
  // The fake stands in for PowerShell: "encrypting" is hex, "decrypting" reverses it.
  const fake = async (script, input) => (script === PROTECT ? Buffer.from(input).toString('hex').padEnd(32, '0') : Buffer.from(input.replace(/0+$/, ''), 'hex').toString());
  const secret = dpapiSecret(fake);
  const stored = await secret.encrypt('my-token-value-1234');
  assert.match(stored, /^dpapi:[0-9a-f]+$/);
  assert.ok(!stored.includes('my-token'));
  assert.equal((await secret.decrypt(stored)).text, 'my-token-value-1234');
  await assert.rejects(dpapiSecret(async () => 'Access is denied').encrypt('x'));
  await assert.rejects(dpapiSecret(async (script) => (script === PROTECT ? 'ab'.repeat(20) : 'something else')).encrypt('x'));
});

test('backend keeps the token out of settings and only calls the configured organization', async () => {
  const ado = await fakeAdo('tok-1');
  const dir = tmp('backend');
  const backend = createBackend({ dataDir: dir, fetchImpl: fetch, secret: null, info: { mode: 'test' } });
  const { api } = backend;
  await api.saveSettings({ orgUrl: ado.url, auth: 'pat', mode: 'live', hasPat: true, patEnc: 'forged', tokenSource: 'saved' });
  assert.deepEqual(await api.getSettings(), { orgUrl: ado.url, auth: 'pat', mode: 'live', hasPat: false, tokenSource: null });

  // no token yet
  let r = await api.adoRequest({ url: `${ado.url}/_apis/projects` });
  assert.equal(r.status, 0);
  assert.match(r.body, /No access token/);

  // without encryption the token lives in memory, not on disk
  const s = await api.setPat('  tok-1 ');
  assert.deepEqual([s.hasPat, s.tokenSource], [true, 'memory']);
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('tok-1'));
  r = await api.adoRequest({ url: `${ado.url}/_apis/projects?api-version=7.0` });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).value[0].name, 'Project One');
  r = await api.adoRequest({ method: 'PATCH', url: `${ado.url}/_apis/wit/workitems/5`, body: '[]', contentType: 'application/json-patch+json' });
  assert.equal(ado.seen.at(-1).type, 'application/json-patch+json');

  // other hosts, sibling paths and other verbs are refused before any request is made
  const before = ado.seen.length;
  for (const req of [{ url: 'https://example.com/_apis/projects' }, { url: `${ado.url}evil/_apis/projects` }, { url: ado.url.replace('/org', '/other') }, { method: 'DELETE', url: `${ado.url}/_apis/projects` }]) {
    r = await api.adoRequest(req);
    assert.equal(r.status, 0);
    assert.match(r.body, /Blocked/);
  }
  assert.equal(ado.seen.length, before);

  // an encrypting platform stores only the encrypted form, and a fresh start reads it back
  const enc = { encrypt: async (t) => `enc(${Buffer.from(t).toString('base64')})`, decrypt: async (x) => ({ text: Buffer.from(x.slice(4, -1), 'base64').toString(), stale: false }) };
  const dir2 = tmp('backend2');
  const b2 = createBackend({ dataDir: dir2, fetchImpl: fetch, secret: enc });
  await b2.api.saveSettings({ orgUrl: ado.url, auth: 'pat' });
  assert.equal((await b2.api.setPat('tok-1')).tokenSource, 'saved');
  const onDisk = fs.readFileSync(path.join(dir2, 'settings.json'), 'utf8');
  assert.ok(onDisk.includes('patEnc') && !onDisk.includes('tok-1'));
  const b3 = createBackend({ dataDir: dir2, fetchImpl: fetch, secret: enc });
  assert.equal((await b3.api.getSettings()).tokenSource, 'saved');
  assert.equal((await b3.api.adoRequest({ url: `${ado.url}/_apis/projects` })).status, 200);
  await b3.api.setPat('');
  assert.equal((await b3.api.getSettings()).hasPat, false);

  // the cache survives a restart
  api.cacheSet('k', [[1, { rev: 3 }]]);
  backend.flush();
  assert.deepEqual(createBackend({ dataDir: dir, fetchImpl: fetch }).api.cacheGet('k'), [[1, { rev: 3 }]]);
  ado.server.close();
});

test('web server serves the app and answers only its own page', async (t) => {
  const ado = await fakeAdo('env-token');
  const port = 20000 + Math.floor(Math.random() * 20000);
  const dir = tmp('web');
  const child = spawn(process.execPath, [path.join(root, 'src/web/server.js'), '--no-open', '--port', String(port)], { env: { ...process.env, SPRINTPILOT_DATA: dir, SPRINTPILOT_PAT: 'env-token' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => {
    child.kill('SIGTERM');
    ado.server.close();
  });
  let out = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000);
    const onData = (d) => {
      out += d;
      if (out.includes('SprintPilot is running')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => reject(new Error(`server exited (${code}): ${out}`)));
  });
  assert.match(out, /Using the access token from the environment/);

  // the screens
  const page = await raw(port);
  assert.equal(page.status, 200);
  assert.match(page.text, /<div id="root">/);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal((await raw(port, { path: '/core/store.js' })).headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal((await raw(port, { path: '/fonts/b612-latin-400-normal.woff2' })).headers['content-type'], 'font/woff2');
  for (const p of ['/../main/main.js', '/..%2f..%2fREADME.md', '/..%2fmain%2fbackend.js', '/%2e%2e/%2e%2e/package-lock.json', '/..%5c..%5cREADME.md', '/nope.js']) assert.equal((await raw(port, { path: p })).status, 404, p);
  assert.equal((await raw(port, { method: 'POST', path: '/index.html' })).status, 405);

  // who may talk to the API
  assert.equal((await raw(port, { path: '/api/session', headers: { host: 'evil.example' } })).status, 403, 'another host name (DNS rebinding)');
  assert.equal((await raw(port, { path: '/api/session', headers: { origin: 'https://evil.example' } })).status, 403, 'another origin');
  assert.equal((await raw(port, { path: '/api/session', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, 'a cross-site fetch');
  const session = (await raw(port, { path: '/api/session', headers: { 'sec-fetch-site': 'same-origin' } })).json();
  assert.equal(session.mode, 'web');
  assert.match(session.csrf, /^[0-9a-f]{64}$/);
  const call = (method, args = [], headers = {}) => raw(port, { method: 'POST', path: '/api/call', headers: { 'content-type': 'application/json', 'x-sprintpilot-token': session.csrf, ...headers }, body: JSON.stringify({ method, args }) });
  assert.equal((await call('getSettings', [], { 'x-sprintpilot-token': '' })).status, 403, 'no session token');
  assert.equal((await call('getSettings', [], { 'x-sprintpilot-token': 'f'.repeat(64) })).status, 403, 'wrong session token');
  assert.equal((await call('getSettings', [], { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('readPat')).status, 400, 'only the listed calls exist');
  assert.equal((await call('constructor')).status, 400);

  // the real thing, end to end: page -> server -> "Azure DevOps", with the token from the environment
  let r = (await call('getSettings')).json();
  assert.deepEqual(r, { ok: true, value: { hasPat: true, tokenSource: 'env' } });
  r = (await call('saveSettings', [{ orgUrl: ado.url, auth: 'pat', mode: 'live' }])).json();
  assert.equal(r.value.orgUrl, ado.url);
  r = (await call('adoRequest', [{ url: `${ado.url}/_apis/projects?api-version=7.0` }])).json();
  assert.equal(r.value.status, 200);
  assert.equal(ado.seen.at(-1).auth, `Basic ${Buffer.from(':env-token').toString('base64')}`);
  assert.ok(!JSON.stringify(r).includes('env-token'), 'the token is never sent to the page');
  r = (await call('adoRequest', [{ url: 'https://example.com/steal' }])).json();
  assert.match(r.value.body, /Blocked/);
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('env-token'));
  assert.equal((await call('appInfo')).json().value.mode, 'web');
});

/** A fetch that records calls and answers from a list, so no network is needed. */
function scriptedFetch(answers) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    const a = answers.shift() || { status: 200 };
    return new Response(a.body ?? '{}', { status: a.status, headers: a.headers || {} });
  };
  return { fn, calls };
}

test('a saved token only goes to the organization it was saved for', async () => {
  const f = scriptedFetch([]);
  const b = createBackend({ dataDir: tmp('bind'), fetchImpl: f.fn, secret: null });
  await b.api.saveSettings({ orgUrl: 'https://dev.azure.com/contoso', auth: 'pat' });
  await b.api.setPat('tok-a');
  assert.equal((await b.api.adoRequest({ url: 'https://dev.azure.com/contoso/_apis/projects' })).status, 200);

  // A different (or mistyped) organization URL does not get the token.
  for (const other of ['https://dev.azure.com/contoso-evil', 'https://dev.azure.co/contoso', 'https://devazure.example/contoso']) {
    await b.api.saveSettings({ orgUrl: other, auth: 'pat' });
    assert.equal((await b.api.getSettings()).hasPat, false, other);
    const r = await b.api.adoRequest({ url: `${other}/_apis/projects` });
    assert.equal(r.status, 0);
    assert.match(r.body, /saved for another organization/);
  }
  assert.equal(f.calls.length, 1);

  // Back to the right one: the token works again; letter case and a trailing slash do not matter.
  await b.api.saveSettings({ orgUrl: 'https://DEV.azure.com/Contoso/', auth: 'pat' });
  assert.equal((await b.api.getSettings()).hasPat, true);
  assert.equal((await b.api.adoRequest({ url: 'https://dev.azure.com/contoso/_apis/projects' })).status, 200);

  // A token saved by an older version (no organization recorded) is bound to the organization saved with it.
  const dir = tmp('legacy');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ orgUrl: 'https://dev.azure.com/contoso', auth: 'pat', patEnc: 'enc(dG9r)' }));
  const enc = { encrypt: async (t) => `enc(${Buffer.from(t).toString('base64')})`, decrypt: async (x) => ({ text: Buffer.from(x.slice(4, -1), 'base64').toString(), stale: false }) };
  const legacy = createBackend({ dataDir: dir, fetchImpl: f.fn, secret: enc });
  await legacy.api.saveSettings({ orgUrl: 'https://dev.azure.com/other', auth: 'pat' });
  assert.match((await legacy.api.adoRequest({ url: 'https://dev.azure.com/other/_apis/projects' })).body, /saved for another organization/);
});

test('a token is not sent in clear text over http', async () => {
  const f = scriptedFetch([]);
  const b = createBackend({ dataDir: tmp('http'), fetchImpl: f.fn, secret: null });
  await b.api.saveSettings({ orgUrl: 'http://tfs.contoso.local/tfs/DefaultCollection', auth: 'pat' });
  await b.api.setPat('tok-h');
  const r = await b.api.adoRequest({ url: 'http://tfs.contoso.local/tfs/DefaultCollection/_apis/projects' });
  assert.equal(r.status, 0);
  assert.match(r.body, /https/);
  assert.equal(f.calls.length, 0);

  // The person can accept the risk explicitly, for example on an isolated network.
  process.env.SPRINTPILOT_ALLOW_HTTP = '1';
  try {
    assert.equal((await b.api.adoRequest({ url: 'http://tfs.contoso.local/tfs/DefaultCollection/_apis/projects' })).status, 200);
  } finally {
    delete process.env.SPRINTPILOT_ALLOW_HTTP;
  }
});

test('an Azure CLI token only goes to Azure DevOps Services', async () => {
  const f = scriptedFetch([]);
  const execImpl = (cmd, opts, cb) => cb(null, JSON.stringify({ accessToken: 'cli-tok', expires_on: Math.floor(Date.now() / 1000) + 3600 }), '');
  const b = createBackend({ dataDir: tmp('cli'), fetchImpl: f.fn, secret: null, execImpl });
  for (const org of ['https://dev.azure.com/contoso', 'https://contoso.visualstudio.com']) {
    await b.api.saveSettings({ orgUrl: org, auth: 'azcli' });
    assert.equal((await b.api.adoRequest({ url: `${org}/_apis/projects` })).status, 200, org);
    assert.equal(f.calls.at(-1).auth, 'Bearer cli-tok');
  }
  const sent = f.calls.length;
  for (const org of ['https://tfs.contoso.com/tfs/DefaultCollection', 'https://dev.azure.com.evil.example/x', 'https://evilvisualstudio.com/x']) {
    await b.api.saveSettings({ orgUrl: org, auth: 'azcli' });
    const r = await b.api.adoRequest({ url: `${org}/_apis/projects` });
    assert.equal(r.status, 0, org);
    assert.match(r.body, /Azure DevOps Services/);
  }
  assert.equal(f.calls.length, sent);

  // az missing or not signed in: a clear message, no token
  const failing = createBackend({ dataDir: tmp('cli2'), fetchImpl: f.fn, execImpl: (c, o, cb) => cb(new Error('spawn az ENOENT'), '', '') });
  assert.deepEqual(await failing.api.checkAzCli(), { ok: false, message: 'Could not get a token from the Azure CLI. The Azure CLI (az) is not installed or not on PATH.' });
});

test('the backend honours Retry-After and retries a throttled request once', async () => {
  // A fake clock that the fake sleep moves forward, so waits add up as they would for real.
  let t = 1_000_000;
  const waits = [];
  const f = scriptedFetch([
    { status: 429, headers: { 'Retry-After': '3' }, body: '{"message":"TF400733: throttled"}' },
    { status: 200, headers: { 'Retry-After': '2' } },
    { status: 200 },
    { status: 429, headers: { 'Retry-After': '1' } },
    { status: 429, headers: { 'Retry-After': '1' } },
  ]);
  const b = createBackend({ dataDir: tmp('throttle'), fetchImpl: f.fn, secret: null, clock: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
  await b.api.saveSettings({ orgUrl: 'https://dev.azure.com/contoso', auth: 'pat' });
  await b.api.setPat('tok');
  const url = 'https://dev.azure.com/contoso/_apis/projects';
  assert.equal((await b.api.adoRequest({ url })).status, 200, 'retried after the wait');
  assert.equal(waits.length, 1);
  assert.equal(waits[0], 3000);
  // A Retry-After on a successful answer delays the next request.
  assert.equal((await b.api.adoRequest({ url })).status, 200);
  assert.equal(waits.length, 2);
  assert.equal(waits[1], 2000);
  // Throttled twice in a row: give up and report it.
  assert.equal((await b.api.adoRequest({ url })).status, 429);
  assert.equal(f.calls.length, 5);
});

test('desktop guards: only the app window is trusted, only app files are served', () => {
  const { isAppUrl, appFilePath } = require('../src/main/guards.js');
  assert.equal(isAppUrl('app://sprintpilot/index.html'), true);
  assert.equal(isAppUrl('app://sprintpilot'), true);
  for (const u of ['app://sprintpilot.evil/index.html', 'app://sprintpilotx/', 'https://evil.example/', 'file:///C:/x', '', undefined]) assert.equal(isAppUrl(u), false, String(u));
  const dir = path.join(root, 'src', 'renderer');
  assert.equal(appFilePath(dir, 'app://sprintpilot/'), path.join(dir, 'index.html'));
  assert.equal(appFilePath(dir, 'app://sprintpilot/core/store.js'), path.join(dir, 'core', 'store.js'));
  // The URL parser already resolves ".." and "%2e%2e" segments, so these stay inside the folder.
  assert.equal(appFilePath(dir, 'app://sprintpilot/../main/main.js'), path.join(dir, 'main', 'main.js'));
  assert.equal(appFilePath(dir, 'app://sprintpilot/%2e%2e/%2e%2e/package.json'), path.join(dir, 'package.json'));
  for (const u of ['app://sprintpilot/..%2fmain%2fmain.js', 'app://sprintpilot/..%5cmain%5cmain.js', 'app://sprintpilot/%E0%A4%A']) assert.equal(appFilePath(dir, u), null, u);
});
