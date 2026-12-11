// How the screens reach the outside world. Three situations:
//
//  1. Desktop app: the preload script exposes `window.api`; use it as is.
//  2. Browser mode (`npm run web`): the local SprintPilot server answers under
//     /api. It keeps the settings and the access token; this page never sees
//     the token.
//  3. The files served by anything else (a plain static server): there is no
//     way to reach Azure DevOps, so only the demo data works and settings stay
//     in this browser.
const SETTINGS_KEY = 'sprintpilot.settings';

function localOnly() {
  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    } catch {
      return {};
    }
  };
  return {
    getSettings: async () => read(),
    saveSettings: async (s) => {
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
      } catch {
        /* private mode */
      }
      return s;
    },
    setPat: async () => ({ hasPat: false }),
    checkAzCli: async () => ({ ok: false, message: 'Start SprintPilot with "npm run web" to sign in.' }),
    adoRequest: async () => ({ status: 0, body: JSON.stringify({ message: 'This page is not connected to the SprintPilot server. Start it with "npm run web".' }) }),
    cacheGet: async () => null,
    cacheSet: async () => true,
    appInfo: async () => ({ version: 'preview', platform: 'web', mode: 'static' }),
  };
}

function browserBridge() {
  const local = localOnly();
  let session = null;
  const getSession = () => {
    if (!session) {
      session = fetch('api/session', { headers: { Accept: 'application/json' } })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => (j && j.csrf ? j : null))
        .catch(() => null);
    }
    return session;
  };

  async function call(method, ...args) {
    const s = await getSession();
    if (!s) return local[method](...args);
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = await getSession();
      const res = await fetch('api/call', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SprintPilot-Token': current?.csrf || '' }, body: JSON.stringify({ method, args }) });
      const j = await res.json();
      if (j.ok) return j.value;
      // The server was restarted since this page loaded: get the new session and try once more.
      if (j.code === 'session' && attempt === 0) session = null;
      else throw new Error(j.error || 'Request failed.');
    }
    throw new Error('Request failed.');
  }

  const bridge = {
    desktop: false,
    server: false,
    platform: 'web',
    /** Finds out whether the SprintPilot server is behind this page. */
    async ready() {
      bridge.server = Boolean(await getSession());
    },
    getSettings: () => call('getSettings'),
    saveSettings: (s) => call('saveSettings', s),
    setPat: (pat) => call('setPat', pat),
    checkAzCli: () => call('checkAzCli'),
    adoRequest: (req) => call('adoRequest', req).catch(() => ({ status: 0, body: JSON.stringify({ message: 'The SprintPilot server is not answering. Start it again with "npm run web", then refresh.' }) })),
    cacheGet: (key) => call('cacheGet', key).catch(() => null),
    cacheSet: (key, value) => call('cacheSet', key, value).catch(() => false),
    appInfo: () => call('appInfo'),

    /** Browser notification. With ask: true (from a click) it requests permission first. Returns whether it was shown. */
    async notify({ title, body, ask = false } = {}) {
      try {
        if (typeof Notification === 'undefined') return false;
        if (Notification.permission === 'default' && ask) await Notification.requestPermission();
        if (Notification.permission !== 'granted') return false;
        const n = new Notification(title || 'SprintPilot', { body: body || '', icon: 'favicon.png' });
        n.onclick = () => {
          window.focus();
          n.close();
        };
        return true;
      } catch {
        return false;
      }
    },
    openExternal: async (url) => {
      if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener');
    },
    saveFile: async ({ defaultName = 'export.csv', content = '' } = {}) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([`﻿${content}`], { type: 'text/csv' }));
      a.download = defaultName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      return { saved: true };
    },
    onRefresh: () => {},
    onShowAlerts: () => {},
  };
  return bridge;
}

export function getBridge() {
  if (typeof window !== 'undefined' && window.api) return window.api;
  return browserBridge();
}
