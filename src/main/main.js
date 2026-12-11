// SprintPilot desktop app: the window and the operating-system pieces.
// Settings, the access token and every call to Azure DevOps live in backend.js,
// which the browser mode shares. The screen code never sees the token and
// cannot call any other host.
const { app, BrowserWindow, ipcMain, safeStorage, shell, Notification, net, Menu, dialog, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { createBackend } = require('./backend.js');

const APP_ID = 'com.sprintpilot.desktop';
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const APP_ORIGIN = 'app://sprintpilot';

if (process.env.SPRINTPILOT_USER_DATA) app.setPath('userData', process.env.SPRINTPILOT_USER_DATA);
app.setAppUserModelId(APP_ID);

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win = null;
let backend = null;

// The token is encrypted with the operating system's credential store
// (DPAPI on Windows, Keychain on macOS). Newer Electron versions do this
// asynchronously; older ones only have the synchronous calls.
const secret = {
  async encrypt(text) {
    const ok = safeStorage.isAsyncEncryptionAvailable ? await safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable();
    if (!ok) throw new Error('Encryption is not available on this system.');
    const buf = safeStorage.encryptStringAsync ? await safeStorage.encryptStringAsync(text) : safeStorage.encryptString(text);
    return buf.toString('base64');
  },
  async decrypt(stored) {
    const buf = Buffer.from(stored, 'base64');
    if (!safeStorage.decryptStringAsync) return { text: safeStorage.decryptString(buf), stale: false };
    const r = await safeStorage.decryptStringAsync(buf);
    return { text: r.result, stale: Boolean(r.shouldReEncrypt) };
  },
};

function trusted(event) {
  // Custom schemes report a "null" origin, so compare the address itself.
  const url = event.senderFrame?.url || '';
  return url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`);
}

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('Blocked: request did not come from the app window.');
    return fn(...args);
  });
}

function registerIpc() {
  const { api } = backend;
  handle('settings:get', () => api.getSettings());
  handle('settings:save', (incoming) => api.saveSettings(incoming));
  handle('settings:setPat', (pat) => api.setPat(pat));
  handle('auth:checkAzCli', () => api.checkAzCli());
  handle('ado:request', (req) => api.adoRequest(req));
  handle('cache:get', (key) => api.cacheGet(key));
  handle('cache:set', (key, value) => api.cacheSet(key, value));
  handle('app:info', () => api.appInfo());

  handle('app:notify', ({ title, body } = {}) => {
    if (!Notification.isSupported()) return false;
    const n = new Notification({ title: String(title || 'SprintPilot').slice(0, 120), body: String(body || '').slice(0, 400), icon: path.join(__dirname, '..', '..', 'build', 'icon.png') });
    n.on('click', () => {
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send('app:show-alerts');
    });
    n.show();
    return true;
  });

  handle('app:openExternal', (url) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Blocked: only web links can be opened.');
    return shell.openExternal(u.toString());
  });

  handle('app:saveFile', async ({ defaultName = 'export.csv', content = '' } = {}) => {
    const res = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), defaultName), filters: [{ name: 'CSV', extensions: ['csv'] }, { name: 'All files', extensions: ['*'] }] });
    if (res.canceled || !res.filePath) return { saved: false };
    fs.writeFileSync(res.filePath, `﻿${content}`, 'utf8');
    return { saved: true, path: res.filePath };
  });
}

function serveApp() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(RENDERER_DIR, rel));
    if (!file.startsWith(RENDERER_DIR + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [isMac ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Refresh data', accelerator: 'F5', click: () => win?.webContents.send('app:refresh') },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'reload', accelerator: 'CmdOrCtrl+Shift+R' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const ws = backend.getPrivate('windowState') || {};
  win = new BrowserWindow({
    width: ws.width || 1440,
    height: ws.height || 900,
    x: ws.x,
    y: ws.y,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#eef1f5',
    autoHideMenuBar: true,
    title: 'SprintPilot',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  if (ws.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadURL(`${APP_ORIGIN}/index.html`);

  // The window only ever shows the app itself; links open in the default browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(APP_ORIGIN)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('close', () => {
    if (win && !win.isDestroyed()) {
      const maximized = win.isMaximized();
      const b = maximized ? backend.getPrivate('windowState') || {} : win.getBounds();
      backend.setPrivate('windowState', { width: b.width, height: b.height, x: b.x, y: b.y, maximized });
    }
    backend.flush();
  });
  win.on('closed', () => {
    win = null;
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(() => {
    backend = createBackend({
      dataDir: app.getPath('userData'),
      fetchImpl: (url, init) => net.fetch(url, init), // Chromium's network stack: system proxy and certificates
      secret,
      info: { version: app.getVersion(), platform: process.platform, mode: 'desktop', electron: process.versions.electron },
    });
    serveApp();
    registerIpc();
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
