// Builds a ready-to-run copy of the desktop app with @electron/packager.
//
//   npm run dist           this computer's platform
//   npm run dist:win       Windows x64      -> dist/SprintPilot-win32-x64/SprintPilot.exe
//   npm run dist:mac       macOS (Apple silicon)
//   npm run dist:linux     Linux x64
//
// The result is a folder you can zip and hand to someone; there is no installer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const platform = process.argv[2] || process.platform;
const arch = process.argv[3] || (platform === 'darwin' ? 'arm64' : 'x64');
if (!['win32', 'darwin', 'linux'].includes(platform)) {
  console.error(`Unknown platform "${platform}". Use win32, darwin or linux.`);
  process.exit(1);
}

// Only the app itself goes in: no tests, docs, build output or the browser-mode launcher.
const ignore = [/^\/test($|\/)/, /^\/dist($|\/)/, /^\/scripts($|\/)/, /^\/README\.md$/, /^\/start-web\.cmd$/, /^\/\.gitignore$/, /^\/build\/icon\.svg$/];
const icon = { win32: 'build/icon.ico', darwin: 'build/icon.icns', linux: null }[platform];

const options = {
  dir: root,
  name: pkg.productName || pkg.name,
  platform,
  arch,
  out: path.join(root, 'dist'),
  overwrite: true,
  asar: true,
  prune: true,
  ignore,
  appVersion: pkg.version,
  appCopyright: pkg.author ? `Copyright ${new Date().getFullYear()} ${pkg.author}` : undefined,
  win32metadata: { ProductName: pkg.productName || pkg.name, FileDescription: pkg.productName || pkg.name, CompanyName: pkg.author || '' },
};
if (icon && fs.existsSync(path.join(root, icon))) options.icon = path.join(root, icon);

const started = Date.now();
const [out] = await packager(options);
console.log(`\nBuilt ${path.relative(root, out)} in ${Math.round((Date.now() - started) / 1000)}s.`);
console.log(platform === 'win32' ? 'Run SprintPilot.exe inside it, or zip the folder to share it.' : 'Zip the folder to share it.');
