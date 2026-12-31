// App shell: sign-in gate, navigation, routing and the backup reminder.

import * as auth from './auth.js';
import * as db from './db.js';
import * as drive from './drive.js';
import { h, toast, confirmDialog, markNavigation, loader, whileLoading, menuButton } from './ui.js';
import { icon } from './icons.js';
import { billsPage } from './bills.js';
import { analyticsPage } from './analytics.js';
import { billPage } from './billEditor.js';
import { itemsPage, customersPage } from './entities.js';
import { companyPage, companiesPage, listCompanies } from './company.js';

const app = document.getElementById('app');

function signInScreen(error) {
  const btn = h('div', { class: 'gsi' }, loader({ size: 'sm', label: 'Loading Google sign-in...' }));
  const msg = h('p', { class: 'field-error', role: 'alert' }, error || '');
  app.replaceChildren(h('main', { class: 'signin' },
    h('div', { class: 'card signin-card' },
      h('div', { class: 'card-header' },
        h('div', { class: 'brand-mark' }, logo('brand-logo lg'), 'FairBill'),
        h('div', { class: 'card-title' }, 'Sign in to start billing'),
        h('p', { class: 'card-desc' }, auth.driveOn() ? 'GST billing that runs in your browser. Your data stays on this computer and is backed up to your own Google Drive.' : 'GST billing that runs in your browser. Your data stays on this computer, separate for each Google account.')),
      h('div', { class: 'card-content' },
        auth.localOnly()
          ? [h('div', { class: 'alert' }, h('div', { class: 'alert-body' }, 'Google sign-in is not set up on this server (GOOGLE_CLIENT_ID is empty). You can still use FairBill on this computer only.')),
            h('button', { class: 'btn primary wide', onClick: () => start(auth.startLocalSession()) }, 'Continue on this computer')]
          : btn,
        msg)),
    h('p', { class: 'signin-foot' }, h('a', { href: 'privacy.html' }, 'Privacy policy'))));
  if (!auth.localOnly()) {
    auth.renderSignIn(btn, (session, err) => {
      if (err) { msg.textContent = err.message; return; }
      start(session);
    }).catch((e) => { msg.textContent = e.message; });
  }
}

// Theme: light, dark or system default (follows the device; theme.js keeps
// following it). Saved in this browser.
const THEMES = [['light', 'Light', 'sun'], ['system', 'System', 'monitor'], ['dark', 'Dark', 'moon']];
const themeName = (m) => (m === 'system' ? 'System default' : m === 'dark' ? 'Dark' : 'Light');
const themeMode = () => document.documentElement.dataset.themeMode || 'system';
let syncTheme = () => {};
function setThemeMode(mode) {
  const root = document.documentElement;
  root.dataset.themeMode = mode;
  root.dataset.theme = mode === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : mode;
  try { localStorage.setItem('graphite-theme', mode); } catch { /* private mode */ }
  syncTheme();
}

const NAV = [
  ['#/invoices', 'Invoices', 'invoice'],
  ['#/items', 'Items & Services', 'box'],
  ['#/customers', 'Customers', 'users'],
  ['#/companies', 'Companies', 'building'],
];

let main;
// The FairBill logo (same drawing as logo.svg), coloured by the theme.
const LOGO = '<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><rect class="lg-bg" width="64" height="64" rx="14"/>'
  + '<path class="lg-paper" d="M20 12h24a3 3 0 0 1 3 3v36l-4.5-3-4.5 3-4.5-3-4.5 3-4.5-3-4.5 3-4.5-3V15a3 3 0 0 1 3-3z"/>'
  + '<path class="lg-tick" d="M24.5 31.5l5.5 5.5 10-11"/></svg>';
function logo(cls = 'brand-logo') {
  const el = h('span', { class: cls, 'aria-hidden': 'true' });
  el.innerHTML = LOGO; // a fixed string from this file, never user data
  return el;
}

// The Google profile picture, or initials if there is none or it fails to load.
// no-referrer: Google's image server refuses some requests that carry a referrer.
function avatar(session, initials) {
  const el = h('span', { class: 'avatar', 'aria-hidden': 'true', title: session.name + (session.email ? ` (${session.email})` : '') }, initials);
  if (session.picture && /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//.test(session.picture)) {
    const img = h('img', { src: session.picture, alt: '', referrerpolicy: 'no-referrer', decoding: 'async' });
    img.addEventListener('error', () => { img.remove(); el.textContent = initials; });
    el.replaceChildren(img);
  }
  return el;
}

let backupBadge;

async function updateBadge() {
  if (!backupBadge) return;
  const last = await db.getMeta('backup:last', null);
  const changed = db.lastChange();
  if (!last) { backupBadge.textContent = 'Not backed up'; backupBadge.className = 'badge warn backup-badge'; return; }
  const stale = changed > last.at;
  backupBadge.textContent = stale ? 'Changes not backed up' : 'Backed up';
  backupBadge.className = 'badge backup-badge' + (stale ? ' warn' : ' ok');
}

async function start(session) {
  await db.open(session.sub);
  db.onChange(() => { updateBadge(); });

  // The backup badge shows only with Drive backup (see TODO.md: data storage).
  backupBadge = !auth.driveOn() ? null : h('button', {
    type: 'button', class: 'badge backup-badge', title: 'Back up to Google Drive now',
    onClick: async () => {
      backupBadge.disabled = true;
      backupBadge.textContent = 'Backing up...';
      try { await drive.backupNow(); toast('Backed up to Google Drive.'); } catch (e) { toast(e.message, 'error'); }
      backupBadge.disabled = false;
      updateBadge();
    },
  });

  // The menu can be folded to an icon rail on wide screens; the choice is remembered.
  const NAV_KEY = 'billdesk-nav';
  let collapsed = false;
  try { collapsed = localStorage.getItem(NAV_KEY) === 'collapsed'; } catch { /* private mode */ }
  const navLabel = () => (collapsed ? 'Expand menu' : 'Collapse menu');
  const collapseBtn = h('button', { type: 'button', class: 'side-btn nav-toggle', title: navLabel(), 'aria-expanded': String(!collapsed), 'aria-controls': 'app-side',
    onClick: () => {
      collapsed = !collapsed;
      shell.classList.toggle('nav-collapsed', collapsed);
      collapseBtn.setAttribute('aria-expanded', String(!collapsed));
      collapseBtn.title = navLabel();
      collapseBtn.querySelector('span').textContent = navLabel();
      collapseBtn.querySelector('svg').replaceWith(icon(collapsed ? 'panelOpen' : 'panelClose', 17));
      try { localStorage.setItem(NAV_KEY, collapsed ? 'collapsed' : 'open'); } catch { /* private mode */ }
    } }, icon(collapsed ? 'panelOpen' : 'panelClose', 17), h('span', null, navLabel()));
  const navLinks = NAV.map(([href, label, ico]) => h('a', { href, title: label }, icon(ico, 17), h('span', null, label)));
  main = h('main', { class: 'page', id: 'main', tabindex: '-1' });
  const initials = (session.name || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  // Theme row. Full menu: a three-way switch (Light, System, Dark) with a
  // sliding thumb. Icon rail and phones: one icon showing the current mode,
  // which opens the same three choices.
  const themeOpts = THEMES.map(([m, label, ico]) => h('button', {
    type: 'button', role: 'radio', class: 'ts-opt', title: themeName(m), onClick: () => setThemeMode(m),
  }, icon(ico, 14), h('span', null, label)));
  const themeSwitch = h('div', { class: 'theme-switch', role: 'radiogroup', 'aria-label': 'Theme' },
    h('span', { class: 'ts-thumb', 'aria-hidden': 'true' }), themeOpts);
  themeSwitch.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (THEMES.findIndex(([m]) => m === themeMode()) + step + THEMES.length) % THEMES.length;
    setThemeMode(THEMES[next][0]);
    themeOpts[next].focus();
  });
  const themeBtn = menuButton(() => THEMES.map(([m, , ico]) => ({ label: themeName(m), icon: ico, checked: themeMode() === m, onClick: () => setThemeMode(m) })),
    'Theme', { content: [icon('sun', 17), h('span', null, 'Theme')], cls: 'side-btn theme-btn', side: 'right', header: () => h('div', { class: 'menu-name' }, 'Theme') });
  syncTheme = () => {
    const mode = themeMode();
    themeSwitch.dataset.mode = mode;
    THEMES.forEach(([m], i) => { themeOpts[i].setAttribute('aria-checked', String(m === mode)); themeOpts[i].tabIndex = m === mode ? 0 : -1; });
    const label = `Theme: ${themeName(mode)}`;
    themeBtn.setAttribute('aria-label', label);
    themeBtn.title = label;
    themeBtn.querySelector('svg').replaceWith(icon(THEMES.find(([m]) => m === mode)[2], 17));
    themeBtn.querySelector('span').textContent = label;
  };
  syncTheme();

  // On the icon rail the avatar stands for the whole row: it opens a menu with
  // the account and Sign out, so the row stays one item there too.
  const account = menuButton(() => [
    { label: 'Sign out', icon: 'logout', onClick: signOut },
  ], `Account: ${session.name}`, {
    content: avatar(session, initials), cls: 'account-btn', side: 'right',
    header: () => [h('div', { class: 'menu-name' }, session.name), session.email ? h('div', { class: 'menu-email' }, session.email) : null],
  });
  const shell = h('div', { class: 'app-shell' + (collapsed ? ' nav-collapsed' : '') },
    h('aside', { class: 'app-side no-print', id: 'app-side' },
      h('div', { class: 'side-top' },
        h('a', { class: 'app-brand', href: '#/', title: 'FairBill: Home' }, logo(), 'FairBill')),
      h('nav', { class: 'app-nav', 'aria-label': 'Main' }, navLinks),
      h('div', { class: 'side-foot' },
        collapseBtn,
        h('div', { class: 'side-theme' }, themeSwitch, themeBtn),
        backupBadge,
        h('div', { class: 'side-user' },
          account,
          avatar(session, initials),
          h('span', { class: 'user', title: session.email }, session.name),
          h('button', { type: 'button', class: 'btn icon-act', 'aria-label': `Sign out ${session.name}`, title: `Sign out ${session.name}`, onClick: signOut }, icon('logout'))))),
    main);
  app.replaceChildren(shell);

  window.onhashchange = () => route(navLinks);
  // Home is Analytics; a new account starts by adding its first company.
  if ((!location.hash || location.hash === '#/') && !(await listCompanies()).length) location.hash = '#/companies/new';
  route(navLinks);
  updateBadge();
}

async function signOut() {
  const stale = db.lastChange() > ((await db.getMeta('backup:last', null))?.at || 0);
  const msg = stale && auth.driveOn()
    ? 'Some changes are not backed up to Google Drive yet. They stay in this browser and come back when you sign in again. Sign out anyway?'
    : 'Sign out of FairBill?';
  if (!await confirmDialog(msg, { title: 'Sign out', okLabel: 'Sign out' })) return;
  auth.signOut();
  location.hash = '';
  location.reload();
}

let lastHash = location.hash;
async function route(navLinks) {
  if (window.leaveGuard && !await window.leaveGuard()) {
    history.replaceState(null, '', lastHash);
    return;
  }
  window.leaveGuard = null;
  lastHash = location.hash;
  markNavigation();
  const [path, qs] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(qs || '');
  const parts = path.split('/').filter(Boolean);
  // Home (Analytics) has no menu entry: the FairBill logo opens it.
  for (const a of navLinks) {
    if (parts[0] && path.startsWith(a.getAttribute('href').slice(1))) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  const brand = document.querySelector('.app-brand');
  if (parts[0]) brand?.removeAttribute('aria-current'); else brand?.setAttribute('aria-current', 'page');
  main.classList.toggle('wide', parts[0] === 'invoices' && !!parts[1]);
  try {
    await whileLoading(() => showPage(parts, params), { el: main, quiet: true });
  } catch (e) {
    console.error(e);
    main.replaceChildren(h('p', { class: 'warn-box' }, 'Something went wrong: ' + e.message));
  }
  window.scrollTo(0, 0);
  // Name the page in the browser tab, and start screen readers on the new page.
  const heading = main.querySelector('h1')?.textContent || main.querySelector('.bill-id')?.textContent || '';
  document.title = heading ? `${heading} - FairBill` : 'FairBill';
  if (!main.contains(document.activeElement) || document.activeElement === document.body) main.focus({ preventScroll: true });
}

async function showPage(parts, params) {
    if (parts[0] === 'invoices' && parts[1] === 'new') {
      await billPage(main, { companyId: params.get('company'), customerId: params.get('customer'), duplicateOf: params.get('duplicate'), itemIds: (params.get('items') || '').split(',').filter(Boolean) });
    } else if (parts[0] === 'invoices' && parts[1]) await billPage(main, { id: parts[1], generate: params.get('generate') === '1' });
    else if (parts[0] === 'items') await itemsPage(main);
    else if (parts[0] === 'customers') await customersPage(main);
    else if (parts[0] === 'company') location.replace('#/companies');
    else if (parts[0] === 'companies' && parts[1]) await companyPage(main, { id: parts[1] === 'new' ? null : parts[1], onSaved: updateBadge });
    else if (parts[0] === 'companies') await companiesPage(main);
    else if (parts[0] === 'analytics') return location.replace('#/'); // old link to the Analytics tab
    else if (parts[0] === 'invoices') await billsPage(main);
    else await analyticsPage(main); // home
}

// "Skip to content" moves focus without going through the router.
document.querySelector('.skip')?.addEventListener('click', (e) => {
  e.preventDefault();
  document.getElementById('main')?.focus();
});

// Offline support.
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// The start-up animation plays once through (paper, then tick) before the app shows.
await new Promise((ok) => setTimeout(ok, Math.max(0, 1100 - performance.now())));
const session = auth.getSession();
if (session && (session.local ? auth.localOnly() : !auth.localOnly())) start(session);
else signInScreen();

window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || String(e.reason), 'error'));
