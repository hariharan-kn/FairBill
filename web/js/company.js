// Companies (any number; each bill is made by one of them), plus backup and restore.

import * as db from './db.js';
import * as drive from './drive.js';
import { driveOn } from './auth.js';

const localOnly = () => !driveOn(); // no Drive backup: file backup only
import { h, clear, toast, confirmDialog, downloadBlob, dataTable, toCSV } from './ui.js';
import { icon } from './icons.js';
import { STATES, stateName, checkGSTIN } from './gst.js';

const byName = (a, b) => (a.name || '').localeCompare(b.name || '');
export const listCompanies = async () => (await db.all('companies')).sort(byName);
export const getCompanyById = (id) => (id ? db.get('companies', id) : Promise.resolve(null));
// Kept per account, so two people sharing a browser do not share it.
const lastKey = () => 'billdesk-last-company-' + db.userKey();
export const rememberCompany = (id) => { try { localStorage.setItem(lastKey(), id); } catch { /* private mode */ } };
// The company a new bill starts with: the one used last, else the first.
export async function defaultCompanyId() {
  const list = await listCompanies();
  const last = localStorage.getItem(lastKey());
  return (list.find((c) => c.id === last) || list[0])?.id || '';
}

const FIELDS = [
  { section: 'Business', desc: 'Printed at the top of every invoice.' },
  { name: 'name', label: 'Business name', required: true, span: true, maxlength: 120 },
  { name: 'gstin', label: 'GSTIN', upper: true, maxlength: 15, help: 'State fills in from the GSTIN. Leave it empty if this business is not registered under GST (it then cannot issue tax invoices).' },
  { name: 'state', label: 'State', type: 'select', required: true },
  { name: 'address', label: 'Address', type: 'textarea', span: true, required: true, maxlength: 400 },
  { name: 'pincode', label: 'PIN code', maxlength: 6, inputmode: 'numeric' },
  { name: 'phone', label: 'Phone', maxlength: 20 },
  { name: 'email', label: 'Email', maxlength: 120 },
  { section: 'Invoice settings', desc: 'Invoice numbering and the signature block.' },
  { name: 'prefix', label: 'Invoice number prefix', required: true, maxlength: 5, upper: true, help: 'Up to 5 letters, digits or -, different for each company. Numbers look like INV/26-27/0001 and restart each April.' },
  { name: 'signatory', label: 'Authorised signatory', maxlength: 80 },
  { name: 'jurisdiction', label: 'Jurisdiction city', maxlength: 40, help: 'Printed at the bottom as "Subject to Tirupur jurisdiction".' },
  { section: 'Bank details', desc: 'Printed on every invoice so customers know where to pay.' },
  { name: 'bankHolder', label: 'Account holder name', maxlength: 80 },
  { name: 'bankName', label: 'Bank name', maxlength: 80 },
  { name: 'bankAccount', label: 'Account number', maxlength: 20, inputmode: 'numeric' },
  { name: 'bankIfsc', label: 'IFSC', maxlength: 11, upper: true },
  { name: 'bankBranch', label: 'Branch', maxlength: 80 },
  { name: 'upi', label: 'UPI ID', maxlength: 60 },
  { section: 'Terms & conditions', desc: 'Default terms for new invoices. Each invoice can change its own copy while it is a draft.' },
  { name: 'terms', label: 'Terms & conditions', type: 'textarea', span: true, maxlength: 1000, rows: 6,
    placeholder: '1. Goods once sold will not be taken back.\n2. Interest at 18% p.a. on payments after 30 days.' },
];

const squash = (t) => String(t || '').trim().replace(/\s+/g, ' ').toLowerCase();
function check(v, others = []) {
  return {
    name: !v.name ? 'Business name is required.'
      // The same business may be registered in several states: one name with
      // different GSTINs is fine, otherwise names must differ.
      : others.some((o) => squash(o.name) === squash(v.name) && !(o.gstin && v.gstin && o.gstin !== v.gstin))
        ? (v.gstin ? 'Another company has this name and no GSTIN, or the same GSTIN.' : 'Another company has this name. If it is the same business in another state, enter this GSTIN.') : '',
    state: v.state ? '' : 'State is required.',
    address: v.address ? '' : 'Address is required.',
    gstin: checkGSTIN(v.gstin) || (v.gstin && v.state && v.gstin.slice(0, 2) !== v.state ? 'GSTIN does not match the state.' : '')
      || (v.gstin && others.some((o) => o.gstin === v.gstin) ? 'Another company has this GSTIN.' : ''),
    pincode: v.pincode && !/^[1-9]\d{5}$/.test(v.pincode) ? 'PIN code is 6 digits.' : '',
    // A bill number may be 16 characters at most (Rule 46): PREFIX/26-27/0001.
    prefix: !v.prefix ? 'Invoice number prefix is required.'
      : !/^[A-Z0-9-]{1,5}$/.test(v.prefix) ? 'Use up to 5 letters, digits or -.'
        : others.some((o) => (o.prefix || '').toUpperCase() === v.prefix) ? 'Another company uses this prefix. Each company needs its own, so invoice numbers never repeat.' : '',
    bankIfsc: v.bankIfsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.bankIfsc) ? 'IFSC looks like SBIN0001234.' : '',
    email: v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) ? 'Email does not look right.' : '',
    phone: v.phone && !/^\+?[\d\s()-]{6,20}$/.test(v.phone) ? 'Use digits, spaces, +, - or brackets, like +91 98400 12345.' : '',
    upi: v.upi && !/^[\w.-]{2,}@[a-zA-Z][\w.-]*$/.test(v.upi) ? 'UPI ID looks like name@bank.' : '',
    bankAccount: v.bankAccount && !/^\d{6,18}$/.test(v.bankAccount) ? 'Account number is 6 to 18 digits.' : '',
  };
}

// Logo: resized in the browser to at most 360 x 180 px and kept as a PNG data URL,
// so it travels with the backup and prints without the network.
function logoField(current, onChange) {
  const preview = h('div', { class: 'logo-preview' });
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
  const chooseBtn = h('button', { type: 'button', class: 'btn sm', onClick: () => file.click() }, 'Choose image');
  const removeBtn = h('button', {
    type: 'button', class: 'btn sm danger-text',
    onClick: async () => {
      if (!await confirmDialog('Remove the logo? New invoices will print without it once you save.', { title: 'Remove logo', okLabel: 'Remove logo', danger: true })) return;
      show(''); onChange('');
      chooseBtn?.focus();
    },
  }, 'Remove');
  const err = h('div', { class: 'field-error', 'aria-live': 'polite' });
  function show(src) {
    clear(preview);
    preview.append(src ? h('img', { src, alt: 'Company logo' }) : h('span', { class: 'hint' }, 'No logo'));
    removeBtn.hidden = !src;
  }
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    err.textContent = '';
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { err.textContent = 'Choose an image smaller than 5 MB.'; return; }
    try {
      const bmp = await createImageBitmap(f);
      const scale = Math.min(1, 360 / bmp.width, 180 / bmp.height);
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale);
      c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const src = c.toDataURL('image/png');
      show(src);
      onChange(src);
    } catch {
      err.textContent = 'This image could not be read. Use a PNG or JPEG.';
    }
  });
  show(current);
  return h('div', { class: 'field full' },
    h('label', null, 'Logo'),
    h('div', { class: 'logo-row' }, preview,
      chooseBtn, removeBtn, file),
    h('div', { class: 'hint' }, 'PNG or JPEG. Printed at the top left of every invoice.'), err);
}

// One company's details (new when id is empty).
export async function companyPage(root, { id, onSaved } = {}) {
  const existing = id ? await getCompanyById(id) : null;
  if (id && !existing) { root.replaceChildren(h('p', null, 'This company was not found. ', h('a', { href: '#/companies' }, 'Back to companies'))); return; }
  const others = (await listCompanies()).filter((c) => c.id !== id);
  // A new company starts with INV unless another company already uses it.
  const company = existing || { prefix: others.some((o) => o.prefix === 'INV') ? '' : 'INV' };
  const inputs = {};
  const errs = {};
  let grid = null;
  let logo = company.logo || '';
  const logoEl = logoField(logo, (v) => { logo = v; dirty = true; });
  const form = h('form', { class: 'company-form', novalidate: true });
  // Unsaved edits: ask before leaving the page.
  let dirty = false;
  form.addEventListener('input', () => { dirty = true; });
  form.addEventListener('change', () => { dirty = true; });
  window.leaveGuard = async () => !dirty || !form.isConnected
    || confirmDialog('Company details have unsaved changes. Leave without saving?', { title: 'Unsaved changes', okLabel: 'Leave without saving', cancelLabel: 'Stay', danger: true });
  window.onbeforeunload = (e) => { if (dirty && form.isConnected) { e.preventDefault(); e.returnValue = ''; } };

  for (const f of FIELDS) {
    if (f.section) {
      grid = h('div', { class: 'form-grid' });
      form.append(h('section', { class: 'card' },
        h('div', { class: 'card-header' }, h('div', { class: 'card-title' }, f.section), h('p', { class: 'card-desc' }, f.desc)),
        h('div', { class: 'card-content' }, grid)));
      if (f.section === 'Business') grid.append(logoEl);
      continue;
    }
    const id = 'co-' + f.name;
    let input;
    if (f.name === 'state') {
      input = h('select', { id, class: 'input' }, h('option', { value: '' }, 'Choose state'),
        STATES.map(([c, n]) => h('option', { value: c, selected: company.state === c }, `${n} (${c})`)));
    } else if (f.type === 'textarea') {
      input = h('textarea', { id, class: 'input', rows: f.rows || 3, maxlength: f.maxlength, placeholder: f.placeholder || '' }, company[f.name] || '');
    } else {
      input = h('input', { id, class: 'input', value: company[f.name] || '', maxlength: f.maxlength, inputmode: f.inputmode, autocomplete: 'off' });
    }
    if (f.upper) input.addEventListener('input', () => { input.value = input.value.toUpperCase(); });
    inputs[f.name] = input;
    errs[f.name] = h('div', { class: 'field-error', id: id + '-err', 'aria-live': 'polite' });
    input.setAttribute('aria-describedby', id + '-err');
    // A fixed field clears its own error at once.
    input.addEventListener('input', () => { errs[f.name].textContent = ''; input.removeAttribute('aria-invalid'); });
    grid.append(h('div', { class: 'field' + (f.span ? ' full' : '') },
      h('label', { for: id }, f.label, f.required ? h('span', { class: 'req' }, ' *') : null),
      input, f.help ? h('div', { class: 'hint' }, f.help) : null, errs[f.name]));
  }
  inputs.gstin.addEventListener('input', () => {
    const code = inputs.gstin.value.slice(0, 2);
    if (stateName(code)) inputs.state.value = code;
  });

  form.append(h('div', { class: 'save-bar' }, existing ? h('span', { class: 'hint' }, 'Changes apply to this company\'s drafts and new invoices.') : null,
    h('span', { class: 'grow' }),
    h('a', { class: 'btn', href: '#/companies' }, 'Cancel'),
    h('button', { type: 'submit', class: 'btn primary' }, icon('save'), existing ? 'Save company' : 'Add company')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.tagName === 'TEXTAREA' ? el.value.trim() : el.value.trim().replace(/\s+/g, ' ')]));
    const problems = check(v, others);
    let bad = null;
    for (const [k, el] of Object.entries(errs)) {
      el.textContent = problems[k] || '';
      if (problems[k]) inputs[k].setAttribute('aria-invalid', 'true'); else inputs[k].removeAttribute('aria-invalid');
      if (problems[k] && !bad) bad = inputs[k];
    }
    if (bad) { bad.focus(); return; }
    const saved = { ...company, ...v, logo, id: company.id || db.newId(), createdAt: company.createdAt || Date.now(), updatedAt: Date.now() };
    await db.put('companies', saved);
    dirty = false;
    if (!existing) rememberCompany(saved.id);
    toast(existing ? 'Company saved.' : `"${saved.name}" added.`);
    onSaved && onSaved();
    location.hash = '#/companies';
  });

  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null,
      h('a', { class: 'back-link', href: '#/companies' }, icon('back', 14), 'Companies'),
      h('h1', null, existing ? existing.name : 'New company'),
      h('p', null, existing ? 'These details print on this company\'s invoices. Generated invoices keep the details they were made with.' : 'These details print on the invoices you make from this company.'))),
    form,
  );
  setTimeout(() => (existing ? null : inputs.name.focus()), 0);
}

// All companies: a table like the other lists.
export async function companiesPage(root) {
  const rows = await listCompanies();
  const bills = await db.all('bills');
  const used = new Map();
  for (const b of bills) used.set(b.companyId, (used.get(b.companyId) || 0) + 1);
  const refresh = () => companiesPage(root);
  const canDelete = (c) => !used.get(c.id);
  const del = async (list) => {
    const ok = list.filter(canDelete);
    const kept = list.length - ok.length;
    if (!ok.length) { toast('Companies with invoices cannot be deleted.', 'error'); return; }
    const what = ok.length === 1 ? ok[0].name : `${ok.length} companies`;
    if (!await confirmDialog(`Delete ${what}? This cannot be undone.${kept ? ` ${kept === 1 ? '1 company has' : kept + ' companies have'} invoices and will be kept.` : ''}`,
      { title: ok.length === 1 ? 'Delete company' : 'Delete companies', okLabel: 'Delete', cancelLabel: 'Keep', danger: true })) return;
    const n = await db.deleteUnusedCompanies(ok.map((c) => c.id));
    toast(n === ok.length ? (n === 1 ? 'Company deleted.' : `${n} companies deleted.`)
      : `${n ? `${n} deleted. ` : 'Nothing deleted. '}${ok.length - n === 1 ? '1 company got an invoice in another tab, so it was kept.' : `${ok.length - n} companies got invoices in another tab, so they were kept.`}`, n === ok.length ? undefined : 'info');
    refresh();
  };
  const exportCSV = (list) => downloadBlob(new Blob([toCSV(
    ['Name', 'GSTIN', 'State', 'Address', 'PIN', 'Phone', 'Email', 'Invoice prefix', 'Signatory', 'Jurisdiction',
      'Account holder', 'Bank', 'Account', 'IFSC', 'Branch', 'UPI', 'Terms', 'Invoices'],
    list.map((c) => [c.name, c.gstin, stateName(c.state), c.address, c.pincode, c.phone, c.email, c.prefix, c.signatory, c.jurisdiction,
      c.bankHolder, c.bankName, c.bankAccount, c.bankIfsc, c.bankBranch, c.upi, c.terms, used.get(c.id) || 0]),
  )], { type: 'text/csv' }), list.length === 1 ? `company-${(list[0].name || 'company').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.csv` : 'companies.csv');
  const open = (c) => { location.hash = '#/companies/' + c.id; };

  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Companies'), h('p', null, 'Every business you bill from. Each has its own GSTIN, bank details, terms and invoice numbers; pick one on each invoice.'))),
    dataTable({
      rows,
      noun: 'company',
      rowLabel: (c) => c.name,
      searchPlaceholder: 'Search name, GSTIN, state or prefix',
      emptyTitle: 'No companies yet',
      emptyText: 'Add the business you bill from to start.',
      initialSort: { key: 'name' },
      toolbar: [h('a', { class: 'btn primary', href: '#/companies/new' }, icon('plus'), 'New company')],
      columns: [
        { key: 'name', label: 'Name', strong: true },
        { key: 'gstin', label: 'GSTIN', nowrap: true, render: (c) => (c.gstin ? h('span', { class: 'mono' }, c.gstin) : h('span', { class: 'badge outline' }, 'Unregistered')) },
        { key: 'state', label: 'State', value: (c) => stateName(c.state) },
        { key: 'prefix', label: 'Invoice prefix', render: (c) => (c.prefix ? h('span', { class: 'mono' }, c.prefix) : '') },
        { key: 'bills', label: 'Invoices', align: 'right', value: (c) => used.get(c.id) || 0, searchText: () => '' },
      ],
      onRowOpen: open,
      rowActions: (c) => [
        { icon: 'edit', label: 'Edit company', onClick: open, primary: true },
        { icon: 'invoice', label: 'New invoice from this company', onClick: () => { rememberCompany(c.id); location.hash = '#/invoices/new?company=' + encodeURIComponent(c.id); } },
        { icon: 'sheet', label: 'Export CSV', onClick: () => exportCSV([c]) },
        { separator: true },
        { icon: 'trash', label: 'Delete company', danger: true, disabled: !canDelete(c), title: canDelete(c) ? null : `Has ${used.get(c.id)} invoice${used.get(c.id) === 1 ? '' : 's'}`, onClick: () => del([c]) },
      ],
      bulkActions: [
        { icon: 'sheet', label: 'Export CSV', onClick: exportCSV },
        { icon: 'trash', label: 'Delete', danger: true, enabled: (sel) => sel.some(canDelete), why: 'Companies with invoices cannot be deleted.', onClick: del },
      ],
    }),
  );
}

// Not shown in the app for now (no menu item or route) until the storage
// method is decided; see TODO.md.
export async function backupPage(root) {
  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Backup'), h('p', null, localOnly() ? 'Your data lives in this browser only. Download a backup file to keep a copy.' : 'Your data lives in this browser. Keep a copy in Google Drive or in a file.'))),
    await backupCard());
}

async function backupCard() {
  const last = await db.getMeta('backup:last', null);
  const dlKey = 'billdesk-downloaded-' + db.userKey();
  const fmt = (t) => new Date(t).toLocaleString('en-IN');
  const localStatus = () => {
    const changed = db.lastChange();
    const saved = Number(localStorage.getItem(dlKey) || 0);
    return `Last change in this browser: ${changed ? fmt(changed) : 'none yet'}. Last backup file downloaded: ${saved ? fmt(saved) : 'never'}.`
      + (changed && changed > saved ? ' There are changes since then: download a new backup file.' : '');
  };
  const status = h('p', null, localOnly() ? localStatus()
    : last ? `Last backup to Google Drive: ${fmt(last.at)}.` : 'Not backed up to Google Drive yet.');
  const restoreBtn = h('button', { class: 'btn', type: 'button', onClick: () => fileInput.click() }, 'Restore from file');
  const fileInput = h('input', { type: 'file', accept: '.gz,.json', hidden: true });

  const restoreFile = async () => {
    const f = fileInput.files[0];
    fileInput.value = '';
    if (!f) return;
    // Check the file first, so a wrong file is turned away before asking.
    let snap;
    try { snap = await drive.readBackupFile(f); } catch (e) { toast(e.message, 'error'); restoreBtn.focus(); return; }
    const d = snap.data;
    const count = (k) => (d[k] || []).length;
    const when = snap.exportedAt ? ` from ${new Date(snap.exportedAt).toLocaleString('en-IN')}` : '';
    if (!await confirmDialog(`Restore the backup${when} (${count('bills')} invoices, ${count('items')} items, ${count('customers')} customers, ${count('companies') || ((d.meta || []).some((m) => m.key === 'company') ? 1 : 0)} companies)? It replaces ALL data in this browser.`, { title: 'Restore from file', okLabel: 'Replace my data', danger: true })) { restoreBtn.focus(); return; }
    try {
      await db.importAll(snap);
      toast('Restored from file.');
      location.reload();
    } catch (e) { toast(e.message, 'error'); }
  };
  fileInput.addEventListener('change', restoreFile);

  const driveButtons = localOnly() ? [] : [
    h('button', { class: 'btn primary', type: 'button', onClick: async (e) => {
      e.target.disabled = true;
      try {
        const info = await drive.backupNow();
        status.textContent = `Last backup to Google Drive: ${new Date(info.at).toLocaleString('en-IN')}.`;
        toast('Backed up to Google Drive (folder "FairBill").');
      } catch (err) { toast(err.message, 'error'); } finally { e.target.disabled = false; }
    } }, 'Back up to Drive now'),
    h('button', { class: 'btn', type: 'button', onClick: async () => {
      try {
        const f = await drive.latestBackup();
        if (!f) { toast('No FairBill backup found in your Drive.'); return; }
        const when = new Date(f.modifiedTime).toLocaleString('en-IN');
        if (!await confirmDialog(`Restore the Drive backup from ${when}? It replaces ALL data in this browser.`, { title: 'Restore from Drive', okLabel: 'Replace my data', danger: true })) return;
        await drive.restoreFromDrive(f.id);
        toast('Restored from Google Drive.');
        location.reload();
      } catch (err) { toast(err.message, 'error'); }
    } }, 'Restore from Drive'),
  ];

  return h('section', { class: 'card backup-card' },
    h('div', { class: 'card-header' },
      h('div', { class: 'card-title' }, 'Data and backup'),
      h('p', { class: 'card-desc' }, localOnly() ? 'Download a backup file regularly and keep it somewhere safe. Restore it here, or in another browser.'
        : 'Back up to your own Google Drive so you can restore on another computer, or keep a backup file.')),
    h('div', { class: 'card-content' }, status),
    h('div', { class: 'card-footer row-buttons' },
      driveButtons,
      h('button', { class: 'btn', type: 'button', onClick: async () => {
        downloadBlob(await drive.backupBlob(), `billdesk-backup-${new Date().toISOString().slice(0, 10)}.json.gz`);
        localStorage.setItem(dlKey, String(Date.now()));
        if (localOnly()) status.textContent = localStatus();
      } }, 'Download backup file'),
      restoreBtn,
      fileInput));
}
