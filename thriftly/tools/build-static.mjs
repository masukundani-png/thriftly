// Builds a read-only demo of the site into ../docs for GitHub Pages.
// It runs the real server on a temporary seeded database, snapshots the GET endpoints
// as JSON, and ships the unchanged front-end plus a small fetch shim (demo-api.js).
// Usage: node tools/build-static.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(root, '..', 'docs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'emk-'));
const env = { ...process.env, DB_FILE: path.join(tmp, 'd.db'), UPLOADS_DIR: path.join(tmp, 'up'), PORT: '3917' };
const seed = spawnSync(process.execPath, ['seed.js'], { cwd: root, env, encoding: 'utf8' });
if (seed.status) throw new Error(seed.stderr);
const srv = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: 'ignore' });
const get = async p => { const r = await fetch('http://localhost:3917/api' + p); if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); };
try {
  for (let i = 0; i < 50; i++) { try { await get('/meta'); break; } catch { await new Promise(r => setTimeout(r, 200)); } }
  const meta = await get('/meta');
  meta.google_client_id = ''; meta.sms_mode = 'demo'; meta.momo_mode = 'demo';
  const items = await get('/items');
  const full = {};
  for (const it of items) full[it.id] = await get('/items/' + it.id);
  const shops = {};
  for (const id of new Set(items.map(i => i.shop_id ?? 1))) shops[id] = await get('/shops/' + id);
  const data = { generated: Date.now(), meta, items, itemDetail: full, shops };
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'demo-data.js'), 'window.DEMO_DATA = ' + JSON.stringify(data) + ';\n');
} finally { srv.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }

// front-end copy with relative paths (Pages serves from /thriftly/, not /)
const pub = path.join(root, 'public');
for (const f of ['style.css', 'i18n.js', 'icon.svg', 'logo.svg']) fs.copyFileSync(path.join(pub, f), path.join(out, f));
fs.writeFileSync(path.join(out, 'app.js'), fs.readFileSync(path.join(pub, 'app.js'), 'utf8')
  .replace("from '/i18n.js'", "from './i18n.js'")
  .replace(/if \('serviceWorker' in navigator\)[^\n]*\n?/, ''));
fs.writeFileSync(path.join(out, 'manifest.webmanifest'), fs.readFileSync(path.join(pub, 'manifest.webmanifest'), 'utf8').replace(/"\/(?!\/)/g, '"./'));
fs.copyFileSync(path.join(import.meta.dirname, 'demo-api.js'), path.join(out, 'demo-api.js'));
fs.writeFileSync(path.join(out, 'index.html'), fs.readFileSync(path.join(pub, 'index.html'), 'utf8')
  .replace(/(href|src)="\/(?!\/)/g, '$1="./')
  .replace('<script src="./app.js"', '<script src="./demo-data.js"></script>\n<script src="./demo-api.js"></script>\n<script src="./app.js"')
  .replace('<main id="app"', '<div class="demo-banner" style="background:#fff3cd;color:#664d03;text-align:center;padding:.4rem;font-size:.9rem">Read-only preview: browse listings. Sign-up, buying and selling need the full server app.</div>\n<main id="app"'));
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log('Static demo written to', out);
