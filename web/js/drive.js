// Backup of the local database to the signed-in user's Google Drive.
// Scope drive.file: the app can only see files it created itself.
// The backup is one gzip file in a "FairBill" folder; Drive keeps its older
// versions under "Manage versions".

import { config, getSession, loadGoogle } from './auth.js';
import * as db from './db.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FILE_NAME = 'billdesk-backup.json.gz';

let token = null; // { value, expiresAt }

export function hasToken() {
  return !!token && token.expiresAt > Date.now() + 60_000;
}

// Must be called from a click: the first time, Google shows a consent popup.
export async function connect() {
  if (hasToken()) return token.value;
  const google = await loadGoogle();
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: config().googleClientId,
      scope: SCOPE,
      login_hint: getSession()?.email || undefined,
      callback: (resp) => {
        if (resp.error) return reject(new Error('Google Drive access was not given: ' + resp.error));
        if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPE)) {
          return reject(new Error('Please allow FairBill to save its backup file in your Drive.'));
        }
        token = { value: resp.access_token, expiresAt: Date.now() + Number(resp.expires_in) * 1000 };
        resolve(token.value);
      },
      error_callback: (e) => reject(new Error(e?.type === 'popup_closed' ? 'The Google window was closed.' : 'Could not open the Google window. Allow popups for this site.')),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

async function api(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token.value, ...(opts.headers || {}) } });
  if (r.status === 401) {
    token = null;
    throw new Error('Google Drive session expired. Click Backup again.');
  }
  if (!r.ok) throw new Error(`Google Drive error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r;
}

async function find(q) {
  const u = `${API}?q=${encodeURIComponent(q + ' and trashed=false')}&fields=files(id,name,modifiedTime,size)&orderBy=modifiedTime desc&spaces=drive`;
  const { files } = await (await api(u)).json();
  return files[0] || null;
}

async function createMeta(meta, blob) {
  const boundary = 'billdesk' + Math.random().toString(16).slice(2);
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: ${meta.mimeType}\r\n\r\n`,
    blob || '',
    `\r\n--${boundary}--`,
  ]);
  const r = await api(`${UPLOAD}?uploadType=multipart&fields=id,modifiedTime,size`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return r.json();
}

async function folderId() {
  const f = await find(`mimeType='${FOLDER_MIME}' and appProperties has { key='billdesk' and value='folder' }`);
  if (f) return f.id;
  const r = await api(API + '?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'FairBill', mimeType: FOLDER_MIME, appProperties: { billdesk: 'folder' } }),
  });
  return (await r.json()).id;
}

async function gzip(text) {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
}
async function gunzip(blob) {
  return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

export async function backupBlob() {
  return gzip(JSON.stringify(await db.exportAll()));
}

export async function backupNow() {
  if (!hasToken()) await connect();
  const blob = await backupBlob();
  const existing = await find(`name='${FILE_NAME}' and appProperties has { key='billdesk' and value='backup' }`);
  let res;
  if (existing) {
    res = await (await api(`${UPLOAD}/${existing.id}?uploadType=media&fields=id,modifiedTime,size`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/gzip' },
      body: blob,
    })).json();
  } else {
    const parent = await folderId();
    res = await createMeta({ name: FILE_NAME, mimeType: 'application/gzip', parents: [parent], appProperties: { billdesk: 'backup' } }, blob);
  }
  const info = { at: Date.now(), size: blob.size, fileId: res.id };
  await db.setMeta('backup:last', info, { silent: true });
  return info;
}

export async function latestBackup() {
  if (!hasToken()) await connect();
  return find(`name='${FILE_NAME}' and appProperties has { key='billdesk' and value='backup' }`);
}

export async function restoreFromDrive(fileId) {
  if (!hasToken()) await connect();
  const blob = await (await api(`${API}/${fileId}?alt=media`)).blob();
  await db.importAll(JSON.parse(await gunzip(blob)));
}

// Reads and checks a backup file without changing anything.
export async function readBackupFile(file) {
  let snap;
  try {
    const text = file.name.endsWith('.gz') ? await gunzip(file) : await file.text();
    snap = JSON.parse(text);
  } catch { throw new Error('This file could not be read, so nothing was changed. Choose a FairBill backup (.json.gz or .json).'); }
  db.checkSnapshot(snap); // throws a friendly message when the shape is wrong
  return snap;
}
export async function restoreFromFile(file) {
  await db.importAll(await readBackupFile(file));
}
