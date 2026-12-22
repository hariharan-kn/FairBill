// Builds the static site for Cloudflare Pages into dist/:
//   - a copy of web/
//   - config.js with the Google client ID (from the environment or .env)
//   - _headers with the same security headers the Go server sends
//     (the Content-Security-Policy is read from main.go, so the two never drift)
//
// Run: npm run build:pages     then deploy dist/ (see README, "Host on Cloudflare Pages").
import { cpSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');

// Settings: a real environment variable wins over .env, as in main.go.
function readEnvFile(path) {
  const vars = {};
  if (!existsSync(path)) return vars;
  for (let line of readFileSync(path, 'utf8').split('\n')) {
    line = line.replace(/^﻿/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) v = v.slice(1, -1);
    vars[m[1]] = v;
  }
  return vars;
}
const fileVars = readEnvFile(join(root, '.env'));
const setting = (k) => process.env[k] ?? fileVars[k] ?? '';

const clientId = setting('GOOGLE_CLIENT_ID');
if (!clientId) {
  console.error('GOOGLE_CLIENT_ID is empty (set it in .env). The site would run without sign-in, so the build stopped.');
  process.exit(1);
}
if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) {
  console.error('GOOGLE_CLIENT_ID does not look like a Google OAuth client ID (…apps.googleusercontent.com).');
  process.exit(1);
}

// The CSP is the string constant `csp` in main.go: join its quoted parts.
const goSrc = readFileSync(join(root, 'main.go'), 'utf8');
const block = /const csp = ([\s\S]*?)\n\n/.exec(goSrc);
if (!block) { console.error('Could not find the csp constant in main.go.'); process.exit(1); }
const csp = [...block[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join('');
if (!csp.includes("default-src 'self'")) { console.error('The csp read from main.go looks wrong: ' + csp); process.exit(1); }

rmSync(out, { recursive: true, force: true });
cpSync(join(root, 'web'), out, { recursive: true });

const config = { googleClientId: clientId, driveBackup: false, supportEmail: setting('SUPPORT_EMAIL').trim() };
writeFileSync(join(out, 'config.js'), `window.BILLDESK_CONFIG = ${JSON.stringify(config)};\n`);

writeFileSync(join(out, '_headers'), [
  '/*',
  `  Content-Security-Policy: ${csp}`,
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: strict-origin-when-cross-origin',
  '  Cross-Origin-Opener-Policy: same-origin-allow-popups',
  '  X-Frame-Options: DENY',
  '  Cache-Control: no-cache',
  '',
].join('\n'));

console.log(`Built ${out} (client ID ${clientId.slice(0, 6)}…). Deploy the dist folder to Cloudflare Pages.`);
