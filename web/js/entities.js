// Items & Services and Customers: their forms (used both on their own pages
// and as popups from a bill row) and their list pages.

import * as db from './db.js';
import { h, clear, dataTable, formDialog, confirmDialog, toast, downloadBlob, toCSV, loader } from './ui.js';
import { icon } from './icons.js';
import * as hsn from './hsn.js';
import { STATES, stateName, GST_RATES, UNITS, checkGSTIN, checkCode, checkGstRate } from './gst.js';
import { parseScaled, money } from './calc.js';

const norm = (s) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const slug = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'row';

// ---------------- Items & Services ----------------

export async function editItem(existing = null, prefill = {}) {
  const others = (await db.all('items')).filter((i) => i.id !== existing?.id);
  const values = { kind: 'goods', uom: 'NOS', gstRate: '18', ...prefill, ...(existing || {}) };
  const units = UNITS.some(([c]) => c === values.uom) ? UNITS : [[values.uom, values.uom], ...UNITS];
  hsn.load().catch(() => {}); // start loading the code list while the form opens
  const v = await formDialog({
    title: existing ? 'Edit item or service' : 'New item or service',
    submitLabel: existing ? 'Save item' : 'Add item',
    values,
    fields: [
      { name: 'name', label: 'Name', required: true, maxlength: 120, span: true },
      { name: 'hsn', label: 'HSN / SAC code', required: true, span: true, maxlength: 80,
        placeholder: 'Type a code or words, for example 9403 or steel furniture',
        help: 'Search the official GST HSN/SAC list and pick a code.' },
      { name: 'kind', label: 'Type', type: 'select', options: [['goods', 'Goods (HSN)'], ['service', 'Service (SAC)']] },
      { name: 'uom', label: 'Unit (UQC)', type: 'select', required: true, options: units.map(([c, n]) => [c, `${c} - ${n}`]) },
      { name: 'rate', label: 'Default rate (₹)', inputmode: 'decimal', placeholder: '0.00' },
      { name: 'gstRate', label: 'GST %', type: 'select', required: true, options: GST_RATES.map((r) => [r, r + '%']),
        help: '12% and 28% are the slabs used before September 2025.' },
    ],
    enhance: ({ inputs, set }) => hsnPicker(inputs, set),
    validate: (x) => ({
      name: others.some((o) => norm(o.name) === norm(x.name)) ? 'An item with this name already exists.' : '',
      hsn: x.hsn && !/^\d+$/.test(x.hsn) ? 'Pick a code from the list, or type the digits.' : checkCode(x.kind, x.hsn),
      rate: parseScaled(x.rate, 2) === null ? 'Rate must be a number with up to 2 decimals.' : '',
      gstRate: checkGstRate(x.gstRate),
    }),
  });
  if (!v) return null;
  v.gstRate = String(Number(v.gstRate));
  const hsnDesc = await hsn.describe(v.hsn).catch(() => '');
  const item = { ...(existing || { id: db.newId(), createdAt: Date.now() }), ...v, hsnDesc, updatedAt: Date.now() };
  await db.put('items', item);
  toast(existing ? 'Item saved.' : `"${item.name}" added.`);
  return item;
}

// Type-ahead over the HSN/SAC list, attached to the form's HSN input.
function hsnPicker(inputs, set) {
  const input = inputs.hsn;
  const field = input.closest('.field');
  field.classList.add('hsn-field');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  const listId = 'hsn-list-' + Math.random().toString(36).slice(2, 7);
  input.setAttribute('aria-controls', listId);
  const list = h('ul', { class: 'pick-list', role: 'listbox', id: listId, hidden: true });
  const chosen = h('div', { class: 'hsn-chosen', 'aria-live': 'polite' });
  input.after(list, chosen);
  let results = [];
  let active = -1;
  let timer = null;
  let seq = 0;

  const showChosen = async (code) => {
    const d = /^\d+$/.test(code) ? await hsn.describe(code).catch(() => '') : '';
    chosen.textContent = d;
    chosen.hidden = !d;
  };
  showChosen(input.value);

  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const setActive = (i) => {
    active = i;
    const opts = [...list.querySelectorAll('.pick-opt')];
    opts.forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
    if (i >= 0 && opts[i]) {
      input.setAttribute('aria-activedescendant', opts[i].id);
      opts[i].scrollIntoView({ block: 'nearest' });
    }
  };
  const pick = (r) => {
    input.value = r.code;
    set('kind', r.service ? 'service' : 'goods');
    if (r.service && inputs.uom.value === 'NOS') set('uom', 'OTH');
    close();
    showChosen(r.code);
    input.dispatchEvent(new Event('change'));
  };
  const run = async () => {
    const my = ++seq;
    const text = input.value;
    let found = [];
    if (!hsn.ready() && text.trim()) { // first search: the code list is still loading
      clear(list);
      list.append(h('li', { class: 'pick-loading', role: 'presentation' }, loader({ size: 'sm', label: 'Loading HSN/SAC codes...' })));
      list.hidden = false;
    }
    try { found = await hsn.search(text, 40); } catch (e) {
      clear(list);
      list.append(h('li', { class: 'pick-empty' }, e.message));
      list.hidden = false;
      return;
    }
    if (my !== seq) return;
    results = found;
    clear(list);
    if (!text.trim()) { close(); return; }
    if (!found.length) {
      list.append(h('li', { class: 'pick-empty' }, 'No HSN/SAC code matches. Try other words: the official list uses formal terms, for example "seats" for chairs.'));
    } else if (found[0].partial) {
      list.append(h('li', { class: 'pick-note', role: 'presentation' }, 'No code has all your words. Closest codes:'));
    }
    found.forEach((r, i) => list.append(h('li', {
      id: `${listId}-${i}`, role: 'option', class: 'pick-opt', 'aria-selected': 'false',
      onMousedown: (e) => { e.preventDefault(); pick(r); },
    },
    h('span', { class: 'pick-code mono' }, r.code),
    h('span', { class: 'pick-text' }, h('span', null, r.desc), r.path ? h('span', { class: 'pick-path' }, r.path) : null),
    h('span', { class: 'badge outline' }, r.service ? 'SAC' : 'HSN'))));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    setActive(found.length ? 0 : -1);
  };

  input.addEventListener('input', () => { chosen.hidden = true; clearTimeout(timer); timer = setTimeout(run, 150); });
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', (e) => {
    if (list.hidden) { if (e.key === 'ArrowDown') { run(); e.preventDefault(); } return; }
    if (e.key === 'ArrowDown') { setActive(Math.min(active + 1, results.length - 1)); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { setActive(Math.max(active - 1, 0)); e.preventDefault(); }
    else if (e.key === 'Enter') { if (results[active]) { pick(results[active]); e.preventDefault(); } }
    else if (e.key === 'Escape') { close(); e.preventDefault(); e.stopPropagation(); }
  });
  // Typing the kind by hand keeps services on a sensible unit.
  inputs.kind.addEventListener('change', () => {
    if (inputs.kind.value === 'service' && inputs.uom.value === 'NOS') set('uom', 'OTH');
  });
}

export async function itemsPage(root) {
  const rows = await db.all('items');
  const refresh = () => itemsPage(root);
  const del = async (list) => {
    if (!await confirmDialog(`Delete ${list.length === 1 ? (list[0].name || 'this item') : list.length + ' items'}? Invoices already made keep their own copy of the item.`, { title: list.length === 1 ? 'Delete item' : 'Delete items', okLabel: 'Delete', cancelLabel: 'Keep', danger: true })) return;
    await db.delMany('items', list.map((r) => r.id));
    toast(list.length === 1 ? 'Item deleted.' : `${list.length} items deleted.`);
    refresh();
  };
  const exportCSV = (list) => downloadBlob(new Blob([toCSV(
    ['Name', 'Type', 'HSN/SAC', 'Unit', 'Rate', 'GST %'],
    list.map((r) => [r.name, r.kind === 'service' ? 'Service' : 'Goods', r.hsn, r.uom, r.rate === '' || r.rate == null ? '' : Number(r.rate).toFixed(2), r.gstRate]),
  )], { type: 'text/csv' }), list.length === 1 ? `item-${slug(list[0].name)}.csv` : 'items.csv');
  const billWith = (list) => { location.hash = '#/invoices/new?items=' + list.map((r) => encodeURIComponent(r.id)).join(','); };
  const edit = async (r) => { if (await editItem(r)) refresh(); };

  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Items & Services'), h('p', null, 'Goods and services you bill, with their HSN/SAC code, unit and GST rate.'))),
    dataTable({
      rows,
      searchPlaceholder: 'Search name, HSN/SAC or unit',
      emptyTitle: 'No items yet',
      emptyText: 'Add one here, or straight from an invoice row while billing.',
      initialSort: { key: 'name' },
      noun: 'item',
      rowLabel: (r) => r.name,
      toolbar: [h('button', { class: 'btn primary', onClick: async () => { if (await editItem()) refresh(); } }, icon('plus'), 'New item')],
      columns: [
        { key: 'name', label: 'Name', strong: true },
        { key: 'kind', label: 'Type', render: (r) => (r.kind === 'service' ? 'Service' : 'Goods') },
        { key: 'hsn', label: 'HSN/SAC', mono: true, searchText: (r) => `${r.hsn} ${r.hsnDesc || ''}`, render: (r) => h('span', { title: r.hsnDesc || '' }, r.hsn || '') },
        { key: 'uom', label: 'Unit', mono: true },
        { key: 'rate', label: 'Rate (₹)', align: 'right', value: (r) => Number(r.rate || 0), render: (r) => (r.rate ? money(parseScaled(r.rate, 2) ?? 0n) : '') },
        { key: 'gstRate', label: 'GST %', align: 'right', value: (r) => Number(r.gstRate), render: (r) => r.gstRate + '%' },
      ],
      onRowOpen: edit,
      rowActions: (r) => [
        { icon: 'edit', label: 'Edit item', onClick: edit, primary: true },
        { icon: 'invoice', label: 'New invoice with this item', onClick: () => billWith([r]) },
        { icon: 'sheet', label: 'Export CSV', onClick: () => exportCSV([r]) },
        { separator: true },
        { icon: 'trash', label: 'Delete item', danger: true, onClick: () => del([r]) },
      ],
      bulkActions: [
        { icon: 'invoice', label: 'New invoice with these', onClick: billWith },
        { icon: 'sheet', label: 'Export CSV', onClick: exportCSV },
        { icon: 'trash', label: 'Delete', danger: true, onClick: del },
      ],
    }),
  );
}

// ---------------- Customers ----------------

export async function editCustomer(existing = null, prefill = {}) {
  const others = (await db.all('customers')).filter((c) => c.id !== existing?.id);
  const values = { ...prefill, ...(existing || {}) };
  const v = await formDialog({
    title: existing ? 'Edit customer' : 'New customer',
    submitLabel: existing ? 'Save customer' : 'Add customer',
    values,
    fields: [
      { name: 'name', label: 'Name', required: true, maxlength: 120, span: true },
      { name: 'gstin', label: 'GSTIN', upper: true, maxlength: 15, placeholder: 'Leave empty if not registered', help: 'State fills in from the GSTIN.' },
      { name: 'state', label: 'State', type: 'select', required: true, options: [['', 'Choose state'], ...STATES.map(([c, n]) => [c, `${n} (${c})`])] },
      { name: 'address', label: 'Address', type: 'textarea', span: true, maxlength: 400 },
      { name: 'pincode', label: 'PIN code', inputmode: 'numeric', maxlength: 6 },
      { name: 'phone', label: 'Phone', type: 'tel', maxlength: 20 },
      { name: 'email', label: 'Email', type: 'email', maxlength: 120 },
    ],
    onChange: (name, x, set) => {
      if (name === 'gstin' && x.gstin.length >= 2 && stateName(x.gstin.slice(0, 2))) set('state', x.gstin.slice(0, 2));
    },
    validate: (x) => ({
      name: others.some((o) => norm(o.name) === norm(x.name)) ? 'A customer with this name already exists.' : '',
      gstin: checkGSTIN(x.gstin)
        || (x.gstin && others.some((o) => o.gstin === x.gstin) ? 'Another customer has this GSTIN.' : ''),
      state: x.gstin && x.state && x.gstin.slice(0, 2) !== x.state ? 'State does not match the GSTIN.' : '',
      pincode: x.pincode && !/^[1-9]\d{5}$/.test(x.pincode) ? 'PIN code is 6 digits.' : '',
      email: x.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.email) ? 'Email does not look right.' : '',
      phone: x.phone && !/^\+?[\d\s()-]{6,20}$/.test(x.phone) ? 'Use digits, spaces, +, - or brackets, like +91 98400 12345.' : '',
    }),
  });
  if (!v) return null;
  const c = { ...(existing || { id: db.newId(), createdAt: Date.now() }), ...v, updatedAt: Date.now() };
  await db.put('customers', c);
  toast(existing ? 'Customer saved.' : `"${c.name}" added.`);
  return c;
}

export async function customersPage(root) {
  const rows = await db.all('customers');
  const refresh = () => customersPage(root);
  const del = async (list) => {
    if (!await confirmDialog(`Delete ${list.length === 1 ? (list[0].name || 'this customer') : list.length + ' customers'}? Invoices already made keep their own copy of the customer.`, { title: list.length === 1 ? 'Delete customer' : 'Delete customers', okLabel: 'Delete', cancelLabel: 'Keep', danger: true })) return;
    await db.delMany('customers', list.map((r) => r.id));
    toast(list.length === 1 ? 'Customer deleted.' : `${list.length} customers deleted.`);
    refresh();
  };
  const exportCSV = (list) => downloadBlob(new Blob([toCSV(
    ['Name', 'GSTIN', 'State', 'Address', 'PIN', 'Phone', 'Email'],
    list.map((r) => [r.name, r.gstin, stateName(r.state), r.address, r.pincode, r.phone, r.email]),
  )], { type: 'text/csv' }), list.length === 1 ? `customer-${slug(list[0].name)}.csv` : 'customers.csv');
  const edit = async (r) => { if (await editCustomer(r)) refresh(); };

  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Customers'), h('p', null, 'People and businesses you bill. GSTIN decides the state.'))),
    dataTable({
      rows,
      searchPlaceholder: 'Search name, GSTIN, phone or email',
      emptyTitle: 'No customers yet',
      emptyText: 'Add one here, or straight from an invoice while billing.',
      initialSort: { key: 'name' },
      noun: 'customer',
      rowLabel: (r) => r.name,
      toolbar: [h('button', { class: 'btn primary', onClick: async () => { if (await editCustomer()) refresh(); } }, icon('plus'), 'New customer')],
      columns: [
        { key: 'name', label: 'Name', strong: true },
        { key: 'gstin', label: 'GSTIN', render: (r) => (r.gstin ? h('span', { class: 'mono' }, r.gstin) : h('span', { class: 'badge outline' }, 'Unregistered')) },
        { key: 'state', label: 'State', value: (r) => stateName(r.state) },
        { key: 'phone', label: 'Phone' },
        { key: 'email', label: 'Email' },
      ],
      onRowOpen: edit,
      rowActions: (r) => [
        { icon: 'edit', label: 'Edit customer', onClick: edit, primary: true },
        { icon: 'invoice', label: 'New invoice for this customer', onClick: () => { location.hash = '#/invoices/new?customer=' + encodeURIComponent(r.id); } },
        { icon: 'sheet', label: 'Export CSV', onClick: () => exportCSV([r]) },
        { separator: true },
        { icon: 'trash', label: 'Delete customer', danger: true, onClick: () => del([r]) },
      ],
      bulkActions: [
        { icon: 'sheet', label: 'Export CSV', onClick: exportCSV },
        { icon: 'trash', label: 'Delete', danger: true, onClick: del },
      ],
    }),
  );
}
