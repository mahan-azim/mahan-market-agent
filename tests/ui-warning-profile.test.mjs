import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(root, 'public/index.html'), 'utf8');
const script = readFileSync(path.join(root, 'public/assets/app.js'), 'utf8');
const css = readFileSync(path.join(root, 'public/assets/style.css'), 'utf8');

test('profile starts hidden and only opens after an account is loaded', () => {
  assert.match(html, /class="nav-link hidden" id="profile-nav" href="#profile"/);
  assert.match(html, /class="view hidden" id="view-profile" aria-hidden="true" inert/);
  assert.match(script, /profile\.inert=!state\.currentUser/);
  assert.match(script, /requested !== "profile" \|\| state\.currentUser/);
});

test('warning is easily distinguishable in light mode', () => {
  assert.match(css, /body\[data-theme-mode="light"\] \.prediction-warning\{background:#37131e;border:2px solid #c02949;color:#fff0f2/);
  assert.match(css, /body\[data-theme-mode="light"\] \.prediction-warning strong\{color:#ffc5cc\}/);
  assert.match(html, /prediction-warning" role="alert"/);
});

test('existing refresh button is preserved', () => {
  assert.match(html, /id="refresh-btn" class="button button-outline">↻ بروزرسانی<\/button>/);
  assert.match(script, /\$\("#refresh-btn"\)\.addEventListener\("click", refresh\)/);
});

test('app, style and help assets are versioned for browser caches', () => {
  assert.match(html, /\/assets\/style\.css\?v=[a-z0-9-]+"/);
  assert.match(html, /\/assets\/app\.js\?v=[a-z0-9-]+"/);
  assert.match(html, /\/assets\/help\.js\?v=[a-z0-9-]+"/);
});
