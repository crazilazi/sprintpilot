// Settings, the access token and every call to Azure DevOps, with no Electron
// in it. The desktop app (main.js) and the browser mode (web/server.js) both
// run this same code, so the rules about what may be called, and where the
// token may go, are identical in both.
const fs = require('node:fs');
const path = require('node:path');
const { exec } = require('node:child_process');

// The Azure DevOps resource id, the same for every organization.
const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798';
// Kept in settings.json but never handed to the screens.
const PRIVATE_KEYS = ['patEnc', 'windowState'];
const CERT_CODES = new Set(['SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_HAS_EXPIRED', 'UNABLE_TO_GET_ISSUER_CERT']);
const REACH_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function explainNetworkError(e) {
  if (e?.name === 'AbortError') return 'Azure DevOps took too long to answer.';
  const code = e?.cause?.code || e?.code || '';
  if (CERT_CODES.has(code)) return 'The connection’s certificate was not trusted. On a company network that inspects traffic, use Node.js 22.15 or newer (it then trusts the certificates Windows trusts), or set NODE_EXTRA_CA_CERTS to your company’s root certificate.';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'That server could not be found. Check the organization URL and your network or VPN.';
  if (REACH_CODES.has(code)) return 'Azure DevOps could not be reached. If your network needs a proxy, set HTTPS_PROXY before starting.';
  return e?.cause?.message || e?.message || String(e);
}

/**
 * dataDir   where settings.json and cache.json live
 * fetchImpl the fetch to use (Electron's network stack, or Node's)
 * secret    { encrypt(text) -> string, decrypt(string) -> { text, stale } } or null when the
 *           platform offers no encryption; the token is then kept in memory for this run only
 * info      static facts returned by appInfo()
 */
function createBackend({ dataDir, fetchImpl, secret = null, info = {} }) {
  const file = (name) => path.join(dataDir, name);
  let settings = readJson(file('settings.json'), {});
  let sessionPat = null; // a token that could not be encrypted: this run only
  let patCache = null; // the decrypted token, so decryption runs once
  let cache = null;
  let cacheTimer = null;
  let cliToken = null;

  const save = () => writeJson(file('settings.json'), settings);
  const envPat = () => (process.env.SPRINTPILOT_PAT || process.env.AZURE_DEVOPS_EXT_PAT || '').trim();
  const tokenSource = () => (envPat() ? 'env' : settings.patEnc ? 'saved' : sessionPat ? 'memory' : null);

  function publicSettings() {
    const rest = { ...settings };
    for (const k of PRIVATE_KEYS) delete rest[k];
    const source = tokenSource();
    return { ...rest, hasPat: Boolean(source), tokenSource: source };
  }

  async function readPat() {
    if (envPat()) return envPat();
    if (sessionPat) return sessionPat;
    if (patCache) return patCache;
    if (!settings.patEnc || !secret) return null;
    try {
      const { text, stale } = await secret.decrypt(settings.patEnc);
      if (stale && text) {
        settings.patEnc = await secret.encrypt(text);
        save();
      }
      patCache = text || null;
      return patCache;
    } catch {
      return null;
    }
  }

  async function storePat(pat) {
    sessionPat = null;
    patCache = null;
    delete settings.patEnc;
    if (pat) {
      try {
        if (!secret) throw new Error('no encryption on this platform');
        settings.patEnc = await secret.encrypt(pat);
        patCache = pat;
      } catch {
        delete settings.patEnc;
        sessionPat = pat; // kept in memory for this run only
      }
    }
    save();
  }

  /** Signs in through the Azure CLI (`az login`) instead of a personal access token. */
  function azCliToken() {
    if (cliToken && cliToken.expires - Date.now() > 120000) return Promise.resolve(cliToken.token);
    return new Promise((resolve, reject) => {
      exec(`az account get-access-token --resource ${ADO_RESOURCE} --output json`, { timeout: 45000, windowsHide: true }, (err, stdout, stderr) => {
        if (err) {
          const hint = /not recognized|not found|ENOENT/i.test(`${stderr}${err.message}`) ? 'The Azure CLI (az) is not installed or not on PATH.' : 'Run "az login" in a terminal, then try again.';
          return reject(new Error(`Could not get a token from the Azure CLI. ${hint}`));
        }
        try {
          const j = JSON.parse(stdout);
          const expires = j.expires_on ? Number(j.expires_on) * 1000 : new Date(j.expiresOn).getTime();
          cliToken = { token: j.accessToken, expires: Number.isFinite(expires) ? expires : Date.now() + 30 * 60000 };
          return resolve(cliToken.token);
        } catch {
          return reject(new Error('The Azure CLI returned something unexpected. Run "az login" and try again.'));
        }
      });
    });
  }

  async function authHeader() {
    if (settings.auth === 'azcli') return `Bearer ${await azCliToken()}`;
    const pat = await readPat();
    if (!pat) throw new Error('No access token is saved. Add one in Settings.');
    return `Basic ${Buffer.from(`:${pat}`).toString('base64')}`;
  }

  /** Only the configured organization may be called. */
  function checkAdoUrl(url) {
    const base = new URL(String(settings.orgUrl || '').replace(/\/+$/, ''));
    const target = new URL(url);
    const basePath = base.pathname.replace(/\/+$/, '').toLowerCase();
    const targetPath = target.pathname.toLowerCase();
    const ok = target.origin === base.origin && (basePath === '' || targetPath === basePath || targetPath.startsWith(`${basePath}/`));
    if (!ok) throw new Error('Blocked: that address is outside the configured organization.');
    if (!/^https?:$/.test(target.protocol)) throw new Error('Blocked: unsupported protocol.');
  }

  const api = {
    getSettings: () => publicSettings(),

    saveSettings(incoming) {
      const clean = { ...(incoming || {}) };
      for (const k of [...PRIVATE_KEYS, 'hasPat', 'tokenSource', 'canEncrypt']) delete clean[k];
      if (clean.orgUrl !== settings.orgUrl || clean.auth !== settings.auth) cliToken = null;
      const keep = {};
      for (const k of PRIVATE_KEYS) if (settings[k] !== undefined) keep[k] = settings[k];
      settings = { ...clean, ...keep };
      save();
      return publicSettings();
    },

    async setPat(pat) {
      await storePat(typeof pat === 'string' ? pat.trim() : '');
      return publicSettings();
    },

    async checkAzCli() {
      try {
        await azCliToken();
        return { ok: true };
      } catch (e) {
        return { ok: false, message: e.message };
      }
    },

    async adoRequest(req) {
      const { method = 'GET', url, body, contentType } = req || {};
      try {
        if (!['GET', 'POST', 'PATCH'].includes(method)) throw new Error('Blocked: unsupported method.');
        checkAdoUrl(url);
        const headers = { Accept: 'application/json', Authorization: await authHeader(), 'X-TFS-FedAuthRedirect': 'Suppress' };
        if (body != null) headers['Content-Type'] = contentType || 'application/json';
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60000);
        try {
          const res = await fetchImpl(url, { method, headers, body: body ?? undefined, signal: ctrl.signal });
          return { status: res.status, body: await res.text(), contentType: res.headers.get('content-type') || '' };
        } finally {
          clearTimeout(timer);
        }
      } catch (e) {
        return { status: 0, body: JSON.stringify({ message: explainNetworkError(e) }) };
      }
    },

    cacheGet(key) {
      if (!cache) cache = readJson(file('cache.json'), {});
      return cache[key] ?? null;
    },

    cacheSet(key, value) {
      if (!cache) cache = readJson(file('cache.json'), {});
      cache[key] = value;
      clearTimeout(cacheTimer);
      cacheTimer = setTimeout(() => {
        cacheTimer = null;
        try {
          writeJson(file('cache.json'), cache);
        } catch {
          /* the cache only saves time on the next start */
        }
      }, 1500);
      cacheTimer.unref?.();
      return true;
    },

    appInfo: () => ({ ...info }),
  };

  return {
    api,
    getPrivate: (key) => settings[key],
    setPrivate(key, value) {
      settings[key] = value;
    },
    /** Write anything still pending. Call before the process exits. */
    flush() {
      try {
        save();
        if (cache && cacheTimer) {
          clearTimeout(cacheTimer);
          cacheTimer = null;
          writeJson(file('cache.json'), cache);
        }
      } catch {
        /* exiting anyway */
      }
    },
  };
}

module.exports = { createBackend, explainNetworkError };
