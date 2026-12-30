// Google sign-in (OpenID Connect through Google Identity Services).
// The ID token tells us who the user is; it picks their local database and
// is used as the login hint when we ask for Drive access later.

const SESSION_KEY = 'billdesk-session';

export function config() {
  return window.BILLDESK_CONFIG || { googleClientId: '' };
}

export function localOnly() {
  return !config().googleClientId;
}

// Google Drive backup is a separate switch (GOOGLE_DRIVE_BACKUP=on). Without
// it, Google only signs people in and the data stays in the browser.
export function driveOn() {
  return !localOnly() && !!config().driveBackup;
}

export function getSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}

function saveSession(s) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(s));
}

// Resolves once the Google script has loaded (it is loaded async).
// The script is only fetched when Google is actually needed (not in local-only use).
export function loadGoogle(timeoutMs = 10000) {
  if (!document.querySelector('script[data-gsi]')) {
    const script = Object.assign(document.createElement('script'), { src: 'https://accounts.google.com/gsi/client', async: true });
    script.dataset.gsi = '1'; // dataset is read-only: set its keys, not the object
    document.head.append(script);
  }
  return new Promise((resolve, reject) => {
    const start = Date.now();
    (function wait() {
      if (window.google?.accounts?.id) return resolve(window.google);
      if (Date.now() - start > timeoutMs) return reject(new Error('Could not reach Google. Check the internet connection.'));
      setTimeout(wait, 100);
    })();
  });
}

function decodeJwt(token) {
  const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const json = decodeURIComponent(
    atob(part).split('').map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''),
  );
  return JSON.parse(json);
}

export async function renderSignIn(el, onSignedIn) {
  const google = await loadGoogle();
  const clientId = config().googleClientId;
  google.accounts.id.initialize({
    client_id: clientId,
    auto_select: true,
    callback: (resp) => {
      try {
        const p = decodeJwt(resp.credential);
        if (p.aud !== clientId) throw new Error('Sign-in token is for another app.');
        if (!['accounts.google.com', 'https://accounts.google.com'].includes(p.iss)) throw new Error('Sign-in token is not from Google.');
        if (p.exp * 1000 < Date.now()) throw new Error('Sign-in token has expired. Please sign in again.');
        if (!p.email_verified) throw new Error('This Google account has no verified email.');
        const s = { sub: p.sub, email: p.email, name: p.name || p.email, picture: p.picture || '' };
        saveSession(s);
        onSignedIn(s, null);
      } catch (e) {
        onSignedIn(null, e);
      }
    },
  });
  el.replaceChildren(); // drop the loading animation
  google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular' });
}

export function startLocalSession() {
  const s = { sub: 'local', email: '', name: 'Local user', picture: '', local: true };
  saveSession(s);
  return s;
}

export function signOut() {
  const s = getSession();
  localStorage.removeItem(SESSION_KEY);
  try {
    window.google?.accounts?.id?.disableAutoSelect();
  } catch { /* offline */ }
  return s;
}
