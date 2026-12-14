// The desktop app's two trust checks, kept free of Electron so they can be tested:
// which page may use the IPC bridge, and which file an app:// address may serve.
const path = require('node:path');

const APP_ORIGIN = 'app://sprintpilot';

/**
 * Whether a frame's address is the app's own page.
 * Custom schemes report a "null" origin, so the address itself is compared.
 * @param {string|undefined} url the sender frame's URL
 * @returns {boolean}
 */
function isAppUrl(url) {
  const u = String(url || '');
  return u === APP_ORIGIN || u.startsWith(`${APP_ORIGIN}/`);
}

/**
 * The file an app:// request may read, or null when it points outside the screens folder.
 * @param {string} rendererDir absolute path of the folder holding the screens
 * @param {string} requestUrl the app:// URL asked for
 * @returns {string|null} absolute file path inside rendererDir
 */
function appFilePath(rendererDir, requestUrl) {
  let rel;
  try {
    rel = decodeURIComponent(new URL(requestUrl).pathname);
  } catch {
    return null; // malformed address or escape sequence
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  // SECURITY: "..", including encoded forms decoded above, must not leave the folder.
  const file = path.normalize(path.join(rendererDir, rel));
  return file.startsWith(rendererDir + path.sep) ? file : null;
}

module.exports = { APP_ORIGIN, isAppUrl, appFilePath };
