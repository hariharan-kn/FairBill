// The bill editor. The page is the printed bill (structure of a standard
// Indian GST invoice): you type straight onto it. A draft gets a draft ID
// (DRAFT-0001) when first saved. "Generate invoice" gives it the invoice
// number and freezes it: the bill keeps its own copy of the company, parties,
// items, bank details and terms, so later edits elsewhere never change it.

import * as db from './db.js';
import * as drive from './drive.js';
import * as hsn from './hsn.js';
import { h, add, clear, toast, confirmDialog, iconButton, whileLoading } from './ui.js';
import { icon } from './icons.js';
import { combo } from './combo.js';
import { editItem, editCustomer } from './entities.js';
import { getCompanyById, listCompanies, defaultCompanyId, rememberCompany } from './company.js';
import { STATES, UNITS, GST_RATES, stateName, checkCode, checkGstRate } from './gst.js';
import { computeBill, money, amountInWords, fiscalYear, billNumber, formatScaled, parseScaled } from './calc.js';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const norm = (s) => (s || '').trim().toLowerCase();
const blankLine = () => ({ itemId: '', name: '', hsn: '', uom: '', qty: '1', rate: '', discPct: '', gstRate: '' });
const fmtDate = (iso) => (iso ? iso.split('-').reverse().join('-') : '');
const trim = (s) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);
const pct = (bp) => trim(formatScaled(bp, 2)) + '%';
// Half of a GST rate (CGST or SGST), exact: 0.25% -> 0.125%.
const halfPct = (bp) => trim(formatScaled(bp * 5n, 3)) + '%';
const TRANSPORT = [
  ['By road', 'Own vehicle or hired truck'], ['By road - transporter', 'Through a transport company (LR)'], ['By road - tempo / mini truck', ''],
  ['By rail', 'Railway receipt (RR)'], ['By air', 'Air waybill'], ['By ship / sea', 'Bill of lading'],
  ['Courier', ''], ['Speed post / India Post', ''], ['Hand delivery', ''], ['Customer pickup', 'Buyer collects from our premises'],
  ['Not applicable', 'Services or no movement of goods'],
];
// A4 is 297 mm tall; the sheet has 8 mm padding all round. CSS mm = 96/25.4 px.
const MM = 96 / 25.4;
const SHEET_INNER = (297 - 16) * MM;
const COPIES = [['original', 'Original for recipient'], ['duplicate', 'Duplicate for transporter'], ['triplicate', 'Triplicate for supplier']];
// Which copies "Download PDF" prints: a preference kept in this browser.
export function printCopies() {
  try { const v = JSON.parse(localStorage.getItem('billdesk-copies')); if (Array.isArray(v) && v.length) return v; } catch { /* default */ }
  return ['original'];
}
// Amounts typed in a field show as 4,500.00 when not being edited.
const pretty = (v) => { const p = parseScaled(v, 2); return v && p !== null ? money(p) : (v ?? ''); };

// "Kumar Exports'" and "Sri Lakshmi Traders'", but "Ravi's".
const squashName = (n) => (n || '').trim().replace(/\s+/g, ' ').toLowerCase();
const possessive = (n) => (/s$/i.test(n || '') ? `${n}'` : `${n}'s`);

function partyCopy(c) {
  if (!c) return null;
  const { id, name, gstin = '', state = '', address = '', pincode = '', phone = '', email = '' } = c;
  return { id, name, gstin, state, address, pincode, phone, email };
}

export function newDraft(customer = null) {
  return {
    id: db.newId(), status: 'draft', number: '', date: today(), customer: partyCopy(customer), shipTo: null,
    placeOfSupply: customer?.state || '', reverseCharge: false, transportMode: '', vehicleNo: '', supplyDate: '',
    lines: [], billDiscount: '', notes: '', draftNo: '', createdAt: Date.now(),
  };
}

function lineFromItem(it) {
  return { ...blankLine(), itemId: it.id, name: it.name, hsn: it.hsn || '', uom: it.uom || '', gstRate: it.gstRate ?? '0', rate: it.rate || '' };
}

export function computeFor(bill, company) {
  const interState = !!(company?.state && bill.placeOfSupply && company.state !== bill.placeOfSupply);
  return {
    interState,
    result: computeBill({ lines: bill.lines, billDiscount: bill.billDiscount, interState, reverseCharge: bill.reverseCharge }),
  };
}

function summaryOf(r) {
  return { taxable: r.totals.taxable.toString(), tax: r.totals.tax.toString(), total: r.totals.total.toString() };
}

// Problems with one line's own fields (shown live and checked at finalize).
function lineProblems(l, n) {
  const p = [];
  if (!l.itemId) p.push(`Line ${n}: "${l.name}" is not in your items. Pick it from the list or choose "Add new item".`);
  const code = (l.hsn || '').trim();
  if (code) {
    const e = checkCode(code.startsWith('99') ? 'service' : 'goods', code);
    if (e) p.push(`Line ${n}: ${e}`);
  }
  return p;
}

// Unsaved typing is kept when the page goes away (reload, close): a database
// write cannot finish while the page unloads, so the edits also go to
// localStorage at once and are applied the next time the draft opens.
let flushEdits = null;
const pendingKey = (id) => `billdesk-pending-${db.userKey()}-${id}`;
function takePending(stored, id) {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(pendingKey(id)) || 'null'); } catch { /* ignore */ }
  if (!p || p.bill?.id !== id) return null;
  localStorage.removeItem(pendingKey(id));
  // A new draft that never got saved, or a draft nothing else changed since
  // (another tab, or it became an invoice).
  if (!stored) return p.base === 0 ? p.bill : null;
  return stored.status === 'draft' && stored.updatedAt === p.base ? p.bill : null;
}
const flush = () => { try { flushEdits?.(); } catch { /* page is closing */ } };
window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

// focusTo: a selector to focus after an in-page re-render (keeps keyboard users in place).
export async function billPage(root, { id, companyId = null, customerId, duplicateOf, itemIds = [], generate = false, readOnly = false, copy = null, focusTo = null }) {
  let bill;
  let restored = false;
  if (id) {
    bill = await db.get('bills', id);
    const pending = !readOnly ? takePending(bill, id) : null;
    if (pending) { bill = pending; restored = true; }
    if (!bill) {
      root.replaceChildren(h('p', null, 'This invoice was not found. ', h('a', { href: '#/invoices' }, 'Back to invoices')));
      if (!readOnly) document.title = 'Invoice not found - FairBill';
      return;
    }
  } else if (duplicateOf) {
    const src = await db.get('bills', duplicateOf);
    bill = newDraft();
    if (src) {
      Object.assign(bill, {
        customer: src.customer, shipTo: src.shipTo || null, placeOfSupply: src.placeOfSupply, reverseCharge: !!src.reverseCharge,
        transportMode: src.transportMode || '', lines: structuredClone(src.lines), billDiscount: src.billDiscount, notes: src.notes,
        terms: src.terms, termsEdited: !!src.termsEdited, companyId: src.companyId || '',
      });
    }
  } else {
    bill = newDraft(customerId ? await db.get('customers', customerId) : null);
    if (itemIds.length) {
      const all = await db.all('items');
      bill.lines = itemIds.map((x) => all.find((it) => it.id === x)).filter(Boolean).map(lineFromItem);
    }
  }
  const isDraft = bill.status === 'draft';
  const editable = isDraft && !readOnly;
  // Every bill is made by one of the companies. New bills start with the
  // company asked for, else the one used last.
  const companies = isDraft ? await listCompanies() : [];
  if (isDraft && (companyId || !companies.some((c) => c.id === bill.companyId))) {
    bill.companyId = (companyId && companies.some((c) => c.id === companyId)) ? companyId : await defaultCompanyId();
  }
  // Drafts follow the live company details; invoices use their frozen copy.
  const company = isDraft ? await getCompanyById(bill.companyId) : bill.company;
  const companyHref = bill.companyId ? '#/companies/' + bill.companyId : '#/companies/new';
  // A draft follows the company's terms until its own terms are edited.
  if (isDraft && !bill.termsEdited) bill.terms = company?.terms || '';
  const termsText = () => bill.terms ?? company?.terms ?? '';
  let items = await db.all('items');
  let customers = await db.all('customers');
  // Drafts follow the live customer details, like they follow the company's;
  // an invoice keeps the copy it was made with.
  if (isDraft) {
    const fresh = (p) => (p?.id ? customers.find((c) => c.id === p.id) : null);
    if (fresh(bill.customer)) bill.customer = partyCopy(fresh(bill.customer));
    if (fresh(bill.shipTo)) bill.shipTo = partyCopy(fresh(bill.shipTo));
  }

  // Working copy of the lines, plus one blank line to type into.
  const lines = bill.lines.map((l) => ({ ...l }));
  if (editable) lines.push(blankLine());
  const realLines = () => lines.filter((l) => l.itemId || l.name.trim());

  // ---------- saving ----------
  let saveTimer = null;
  const saveState = h('span', { class: 'muted save-state', 'aria-live': 'polite' }, editable && bill.updatedAt ? 'Saved' : '');
  function scheduleSave() {
    if (!editable) return;
    saveState.textContent = 'Saving...';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveDraft().catch((e) => toast(e.message, 'error')); }, 500);
  }
  let draftNoP = null;
  let delBtn = null;
  async function saveDraft() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!bill.customer && !realLines().length && !bill.updatedAt) { saveState.textContent = ''; return true; }
    if (!bill.draftNo) {
      draftNoP = draftNoP || db.nextDraftNo();
      bill.draftNo = await draftNoP;
      paintIds();
    }
    bill.lines = realLines().map((l) => ({ ...l }));
    bill.fy = fiscalYear(bill.date);
    bill.summary = summaryOf(computeFor(bill, company).result);
    const base = bill.updatedAt || 0; // the version this tab has
    bill.updatedAt = Math.max(Date.now(), base + 1);
    try {
      await db.saveDraft(bill, base);
    } catch (e) {
      bill.updatedAt = base;
      if (!(e instanceof db.StaleBill)) throw e;
      // Changed in another tab: never overwrite it; show what is stored now.
      toast(e.message + ' Your last edits here were not saved.', 'error');
      if (e.stored) billPage(root, { id: bill.id, focusTo: '.bill-id' });
      else {
        root.replaceChildren(h('p', { class: 'warn-box' }, 'This draft was deleted in another tab or window. ', h('a', { href: '#/invoices' }, 'Back to invoices')));
        document.title = 'Draft deleted - FairBill';
        localStorage.removeItem(pendingKey(bill.id));
        root.querySelector('a')?.focus();
      }
      return false;
    }
    saveState.textContent = 'Saved';
    if (delBtn) delBtn.hidden = false;
    refreshPlan();
    if (!id && location.hash.startsWith('#/invoices/new')) history.replaceState(null, '', '#/invoices/' + bill.id);
    return true;
  }
  const changed = () => { recompute(); scheduleSave(); };

  // ---------- small view helpers ----------
  const errorsBox = h('div', { class: 'bill-errors', role: 'alert', hidden: true });
  // An editable value on the paper, or plain text on a finalized bill.
  const ink = (value, onInput, attrs = {}) => (editable
    ? h('input', { class: 'ink', value: value ?? '', ...attrs, onInput: (e) => { onInput(e.target.value); changed(); } })
    : h('span', { class: attrs.class ? attrs.class.replace('ink', '').trim() : null }, value ?? ''));
  const kv = (label, value) => h('div', { class: 'kv-row' }, h('span', { class: 'k' }, label), h('span', { class: 'v' }, value));
  const stateWithCode = (code) => (code ? [stateName(code), ' ', h('span', { class: 'code-chip' }, code)] : '');

  // ---------- header ----------
  // On screen: choose which copies to print. On the printed sheet: one text mark.
  const copyMarks = readOnly
    ? h('div', { class: 'copies printed' }, COPIES.filter(([k]) => k === (copy || 'original')).map(([, label]) => h('div', { class: 'copy-mark' }, label)))
    : h('div', { class: 'copies', role: 'group', 'aria-label': 'Copies to print' },
      h('div', { class: 'copies-label no-print', title: 'Applies to every PDF you download in this browser' }, 'Copies in every PDF'),
      COPIES.map(([k, label]) => h('label', { class: 'copy' },
        h('input', {
          type: 'checkbox', checked: printCopies().includes(k),
          onChange: () => {
            const boxes = [...copyMarks.querySelectorAll('input')];
            if (!boxes.some((x) => x.checked)) boxes[0].checked = true; // at least the original
            const on = boxes.map((x, n) => (x.checked ? COPIES[n][0] : null)).filter(Boolean);
            localStorage.setItem('billdesk-copies', JSON.stringify(on.length ? on : ['original']));
            toast(`Every PDF now includes: ${COPIES.filter(([c]) => (on.length ? on : ['original']).includes(c)).map(([, l]) => l.split(' ')[0]).join(', ')}.`);
          },
        }), h('span', null, label))));

  function companyBlock() {
    if (!company?.name) {
      return h('div', { class: 'co' }, h('p', { class: 'warn-box' }, company ? 'This company\'s details are missing. ' : 'No company yet. ', h('a', { href: companyHref }, company ? 'Fill them in' : 'Add your company'), ' before generating the invoice.'));
    }
    return h('div', { class: 'co' },
      h('div', { class: 'co-name' }, company.name),
      h('div', { class: 'pre' }, [company.address, [stateName(company.state), company.pincode].filter(Boolean).join(' - ')].filter(Boolean).join('\n')),
      [company.phone, company.email].some(Boolean) ? h('div', null, [company.phone, company.email].filter(Boolean).join('  |  ')) : null);
  }

  const head = h('header', { class: 'inv-head' + (company?.logo ? '' : ' no-logo') },
    company?.logo ? h('div', { class: 'logo-box' }, h('img', { src: company.logo, alt: (company.name || '') + ' logo' })) : null,
    companyBlock(),
    copyMarks);

  // No GSTIN line at all when the company has none.
  const gstinBand = company?.gstin ? h('div', { class: 'gstin-band' }, 'GSTIN  ', h('b', null, company.gstin)) : null;
  const rcLine = h('div', { class: 'rc-line' });
  // "Tax Invoice" is the title required by CGST Rule 46. A printed draft says it is not one.
  const titleBand = h('div', { class: 'title-band' }, h('div', { class: 'doc-title' }, isDraft && readOnly ? 'Draft (not a tax invoice)' : 'Tax Invoice'), rcLine);
  const paintRc = () => { rcLine.textContent = `(Tax is payable on reverse charge: ${bill.reverseCharge ? 'Yes' : 'No'})`; };
  paintRc();

  // ---------- invoice details | transport and supply ----------
  const dateInput = (value, label, onSet) => (editable
    ? h('input', { class: 'ink', type: 'date', value, 'aria-label': label, onChange: (e) => { onSet(e.target.value, e.target); changed(); } })
    : fmtDate(value));

  const rcSelect = editable
    ? h('select', { class: 'ink', 'aria-label': 'Reverse charge', onChange: (e) => { bill.reverseCharge = e.target.value === 'Y'; paintRc(); changed(); } },
      h('option', { value: 'N', selected: !bill.reverseCharge }, 'No'), h('option', { value: 'Y', selected: !!bill.reverseCharge }, 'Yes'))
    : (bill.reverseCharge ? 'Yes' : 'No');

  // Place of supply normally is the ship-to (or bill-to) state; flag it when it is not.
  function paintPos() {
    if (!editable) return;
    const st = bill.customer?.state;
    const differs = !!(st && bill.placeOfSupply && st !== bill.placeOfSupply);
    posSelect.classList.toggle('pos-diff', differs);
    posSelect.title = differs ? `Differs from the bill to party's state (${stateName(st)}). Check that this is right.` : '';
  }
  const posSelect = editable
    ? h('select', { class: 'ink', 'aria-label': 'Place of supply', onChange: (e) => { bill.placeOfSupply = e.target.value; paintPos(); changed(); } },
      h('option', { value: '' }, 'Choose state'), STATES.map(([c, n]) => h('option', { value: c, selected: bill.placeOfSupply === c }, `${n} (${c})`)))
    : h('span', null, stateWithCode(bill.placeOfSupply));

  const idRows = h('div');
  function paintIds() {
    add(clear(idRows),
      // One number only: the invoice number once generated, the draft number before.
      bill.number ? kv('Invoice No.', h('b', { class: 'mono' }, bill.number))
        : kv('Draft No.', bill.draftNo ? h('span', { class: 'mono' }, bill.draftNo) : h('span', { class: 'muted' }, readOnly ? '—' : 'Given on first save')));
    if (draftIdBadge) draftIdBadge.textContent = bill.number || bill.draftNo || 'New draft';
    paintTitle();
  }
  // The browser tab names the bill (not while rendering pages for a PDF).
  function paintTitle() {
    if (!readOnly) document.title = `${bill.number || bill.draftNo || 'New draft'} - FairBill`;
  }
  let draftIdBadge = null;
  paintIds();

  function transportPicker() {
    let typed = false;
    const pick = combo({
      value: bill.transportMode,
      label: 'Transport mode',
      placeholder: 'Choose or type',
      max: TRANSPORT.length,
      search: (t) => TRANSPORT
        .filter(([m, sub]) => !typed || !t || norm(m + ' ' + sub).includes(norm(t)))
        .map(([m, sub]) => ({ label: m, sub, value: m })),
      onPick: (m) => { bill.transportMode = m; changed(); },
      onText: (t) => { bill.transportMode = t.slice(0, 40); changed(); },
    });
    pick.classList.add('transport-combo');
    pick.input.maxLength = 40;
    // Show every choice when opened from a filled box.
    pick.input.addEventListener('focus', () => { typed = false; pick.input.select(); });
    pick.input.addEventListener('input', () => { typed = true; }, true);
    return pick;
  }

  let supplyInput = null;
  const details = h('section', { class: 'grid2 details' },
    h('div', { class: 'cell' },
      idRows,
      kv('Invoice date', dateInput(bill.date, 'Invoice date', (v, el) => {
        bill.date = v || today();
        if (el && !v) el.value = bill.date; // cannot be empty: show the date that is used
        if (supplyInput && !bill.supplyDate) supplyInput.value = bill.date; // supply date follows until set
        paintTitle();
      })),
      kv('Reverse charge (Y/N)', rcSelect),
      kv('State', stateWithCode(company?.state))),
    h('div', { class: 'cell' },
      kv('Transport mode', editable ? transportPicker() : bill.transportMode),
      kv('Vehicle number', ink(bill.vehicleNo, (v) => { bill.vehicleNo = v.toUpperCase(); }, { placeholder: 'TN-00-AA-0000', 'aria-label': 'Vehicle number', maxlength: 20, class: 'ink upper' })),
      kv('Date of supply', supplyInput = dateInput(bill.supplyDate || bill.date, 'Date of supply', (v, el) => {
        bill.supplyDate = v === bill.date ? '' : v;
        if (el && !v) el.value = bill.date;
      })),
      kv('Place of supply', posSelect)));

  // ---------- bill to | ship to ----------
  function partyDetails(c) {
    if (!c) return h('div', { class: 'party-details muted no-print' }, 'Not chosen yet');
    return h('div', { class: 'party-details' },
      c.address ? kv('Address', h('span', { class: 'pre' }, [c.address, c.pincode].filter(Boolean).join(' - '))) : null,
      kv('GSTIN', c.gstin ? h('span', { class: 'mono' }, c.gstin) : 'Unregistered'),
      kv('State', stateWithCode(c.state)),
      c.phone || c.email ? kv('Contact', [c.phone, c.email].filter(Boolean).join('  |  ')) : null);
  }

  function partyPicker(label, getCurrent, onSet) {
    const picker = combo({
      value: getCurrent()?.name || '',
      label,
      placeholder: 'Type customer name',
      search: (t) => customers
        .filter((c) => !t || norm(c.name).includes(norm(t)) || (c.gstin || '').includes(t.toUpperCase()) || (c.phone || '').includes(t))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => ({ label: c.name, sub: c.gstin || stateName(c.state), value: c })),
      onPick: (c) => onSet(c, true),
      createLabel: (t) => (t ? `+ Add new customer "${t}"` : '+ Add new customer'),
      onCreate: async (t) => {
        const c = await editCustomer(null, { name: t });
        if (c) {
          customers = await db.all('customers');
          picker.input.value = c.name;
          onSet(c, true);
        } else picker.input.focus();
      },
      onText: (t) => { const cur = getCurrent(); if (cur?.name && norm(t) !== norm(cur.name)) onSet(null, false); },
    });
    return picker;
  }

  const billToDetails = h('div');
  const shipToBody = h('div');
  let billPicker = null;

  function paintBillTo() {
    billToDetails.replaceChildren(partyDetails(bill.customer));
  }
  // Place of supply for goods billed to one party and shipped to another is the
  // bill-to party's state (IGST Act s.10(1)(b)).
  function setPlaceFromParties() {
    const st = bill.customer?.state;
    if (st) {
      bill.placeOfSupply = st;
      if (editable) posSelect.value = st;
    }
  }
  function focusNextLine() {
    setTimeout(() => {
      const rows = [...tbody.rows].filter((tr) => tr.querySelector('.item-cell'));
      rows[rows.length - 1]?.querySelector('.item-cell .combo-input')?.focus();
    }, 0);
  }

  function paintShipTo() {
    clear(shipToBody);
    const same = !bill.shipTo;
    if (editable) {
      shipToBody.append(h('label', { class: 'check same-as no-print' },
        h('input', {
          type: 'checkbox', checked: same, 'aria-label': 'Ship to same as bill to',
          onChange: (e) => {
            bill.shipTo = e.target.checked ? null : (bill.customer ? { ...bill.customer } : { id: '', name: '', state: '' });
            if (!e.target.checked) bill.shipTo.name = bill.shipTo.name || '';
            paintShipTo();
            setPlaceFromParties();
            changed();
            shipToBody.querySelector('.same-as input')?.focus();
          },
        }), 'Same as bill to'));
    }
    if (same) {
      shipToBody.append(h('div', { class: 'party-name' }, bill.customer?.name || ''), partyDetails(bill.customer));
      return;
    }
    const name = editable
      ? partyPicker('Ship to party', () => bill.shipTo, (c, picked) => {
        bill.shipTo = c ? partyCopy(c) : { id: '', name: '', state: '' };
        details2.replaceChildren(partyDetails(c ? bill.shipTo : null));
        if (picked) setPlaceFromParties();
        changed();
      })
      : bill.shipTo.name;
    const details2 = h('div', null, partyDetails(bill.shipTo?.name ? bill.shipTo : null));
    shipToBody.append(h('div', { class: 'party-name' }, name), details2);
  }

  if (editable) {
    billPicker = partyPicker('Bill to party', () => bill.customer, (c, picked) => {
      bill.customer = partyCopy(c);
      paintBillTo();
      if (!bill.shipTo) paintShipTo();
      if (picked) { setPlaceFromParties(); focusNextLine(); }
      changed();
    });
  }
  paintBillTo();
  paintShipTo();

  const parties = h('section', { class: 'grid2 parties' },
    h('div', { class: 'cell' }, h('div', { class: 'cell-title' }, 'Bill to party'),
      h('div', { class: 'party-name' }, editable ? billPicker : bill.customer?.name || ''), billToDetails),
    h('div', { class: 'cell' }, h('div', { class: 'cell-title' }, 'Ship to party'), shipToBody));

  // ---------- lines ----------
  const tbody = h('tbody');
  const tfoot = h('tfoot');
  const thead = h('thead');
  const cellsOf = new Map(); // line -> output cells
  let lastInter = null;

  function fillFromItem(line, it) {
    Object.assign(line, { itemId: it.id, name: it.name, hsn: it.hsn || '', uom: it.uom || '', gstRate: it.gstRate ?? '0' });
    if (!line.rate) line.rate = it.rate || '';
    if (!line.qty) line.qty = '1';
  }

  function hsnEditor(line, i) {
    const picker = combo({
      value: line.hsn,
      label: `HSN or SAC code line ${i + 1}`,
      placeholder: 'Code',
      max: 12,
      search: async (t) => {
        if (!t || t.length < 2) return [];
        const found = await hsn.search(t, 12).catch(() => []);
        return found.map((r) => ({ label: r.code, text: r.code, mono: true, sub: r.desc.length > 48 ? r.desc.slice(0, 46) + '...' : r.desc, value: r }));
      },
      onPick: (r) => { line.hsn = r.code; changed(); },
      onText: (t) => { line.hsn = t.trim(); changed(); },
    });
    picker.classList.add('hsn-combo');
    picker.input.dataset.f = 'hsn';
    return picker;
  }

  // HSN/SAC, unit and GST % come from the item. They show as text with a
  // pencil; one click opens them for this line, so they are not changed by
  // accident. A value that differs from the item is marked.
  const unlocked = new WeakMap(); // line -> Set of open fields
  function lockable(line, i, field, label, display, makeEditor) {
    if (!editable) return display;
    if (!line[field] || unlocked.get(line)?.has(field)) return makeEditor();
    const item = items.find((it) => it.id === line.itemId);
    const differs = item && String(item[field] ?? '') !== String(line[field] ?? '');
    return h('span', { class: 'locked' },
      h('span', { class: 'locked-val' + (differs ? ' differs' : ''), title: differs ? `Changed on this invoice (the item has ${item[field]})` : null }, display),
      iconButton({
        icon: 'edit', label: `Edit ${label} on line ${i + 1}`, cls: 'pencil no-print',
        onClick: () => {
          if (!unlocked.has(line)) unlocked.set(line, new Set());
          unlocked.get(line).add(field);
          renderLines(i, field);
          recompute();
        },
      }));
  }

  // Two header rows: each tax has its own Rate and Amount columns.
  function renderHead(inter) {
    lastInter = inter;
    clear(thead);
    const one = (label, cls = null) => h('th', { rowspan: 2, class: cls }, label);
    const groups = inter ? ['IGST'] : ['CGST', 'SGST'];
    thead.append(
      h('tr', null,
        one('Sr. No.', 'idx'), one('Description of goods / services'), one('HSN/SAC'), one('UOM'),
        one('Qty', 'num'), one('Rate', 'num'), one('Amount', 'num'), one('Disc %', 'num'), one('Taxable value', 'num'),
        editable ? one('GST %', 'num gst-col') : null,
        groups.map((g) => h('th', { colspan: 2, class: 'grp' }, g)),
        one('Total', 'num')),
      h('tr', { class: 'sub-head' }, groups.map(() => [h('th', { class: 'num' }, 'Rate'), h('th', { class: 'num' }, 'Amount')])));
  }

  // Unit: the official GST unit list (UQC), so the code is always valid.
  // GST % is picked from the notified rates, never typed.
  function gstSelect(line, i) {
    const known = line.gstRate !== '' && line.gstRate != null && GST_RATES.some((g) => Number(g) === Number(line.gstRate));
    return h('select', {
      class: 'ink gst', 'aria-label': `GST percent line ${i + 1}`, dataset: { f: 'gstRate' },
      onChange: (e) => { line.gstRate = e.target.value; changed(); },
    },
    line.gstRate === '' ? h('option', { value: '' }, 'GST') : null,
    !known && line.gstRate !== '' ? h('option', { value: line.gstRate, selected: true }, line.gstRate + '% (not a GST rate)') : null,
    GST_RATES.map((g) => h('option', { value: g, selected: known && Number(g) === Number(line.gstRate) }, g + '%')));
  }

  function unitSelect(line, i) {
    const known = UNITS.some(([c]) => c === line.uom);
    return h('select', {
      class: 'ink uom', 'aria-label': `Unit line ${i + 1}`, dataset: { f: 'uom' },
      onChange: (e) => { line.uom = e.target.value; changed(); },
    },
    !line.uom ? h('option', { value: '' }, 'Unit') : null,
    !known && line.uom ? h('option', { value: line.uom, selected: true }, line.uom) : null,
    UNITS.map(([c, n]) => h('option', { value: c, selected: c === line.uom, title: n }, `${c} - ${n}`)));
  }

  const colCount = (inter) => 10 + (editable ? 1 : 0) + (inter ? 2 : 4);
  // Empty row that stretches to fill the sheet, so the column lines run to the
  // bottom of the page like a printed invoice.
  const fillerRow = (inter) => h('tr', { class: 'filler', 'aria-hidden': 'true' },
    Array.from({ length: colCount(inter) - (editable ? 0 : 0) }, () => h('td')));

  function renderLines(focusIndex = -1, focusField = 'qty') {
    clear(tbody);
    cellsOf.clear();
    const inter = computeFor(bill, company).interState;
    renderHead(inter);
    lines.forEach((line, i) => {
      const isBlank = editable && i === lines.length - 1 && !line.itemId && !line.name;
      const out = {
        amount: h('td', { class: 'num' }), taxable: h('td', { class: 'num' }), total: h('td', { class: 'num strong' }),
        r1: h('td', { class: 'num rate' }), a1: h('td', { class: 'num' }),
        r2: inter ? null : h('td', { class: 'num rate' }), a2: inter ? null : h('td', { class: 'num' }),
      };
      cellsOf.set(line, out);

      let itemCell;
      if (editable) {
        const picker = combo({
          value: line.name,
          label: `Item for line ${i + 1}`,
          placeholder: isBlank ? 'Type item or service to add a line' : 'Item or service',
          search: (t) => items
            .filter((it) => !t || norm(it.name).includes(norm(t)) || (it.hsn || '').startsWith(t))
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((it) => ({ label: it.name, sub: [it.hsn, it.rate ? '₹' + pretty(it.rate) : '', (it.gstRate ?? '0') + '%'].filter(Boolean).join(' | '), value: it })),
          onPick: (it) => { fillFromItem(line, it); afterLineChange(i); },
          createLabel: (t) => (t ? `+ Add new item "${t}"` : '+ Add new item or service'),
          onCreate: async (t) => {
            const it = await editItem(null, { name: t });
            if (it) { items = await db.all('items'); fillFromItem(line, it); afterLineChange(i); } else picker.input.focus();
          },
          onText: (t) => {
            line.name = t;
            if (line.itemId) line.itemId = '';
            changed();
            // The first character typed on the blank last line makes it a real
            // line (remove button, qty, rate) with a fresh blank line after it;
            // typing carries on in the same field, suggestions stay open.
            if (isBlank && t.trim() && lines[lines.length - 1] === line) {
              lines.push(blankLine());
              setTimeout(() => {
                renderLines();
                const el = tbody.rows[i]?.querySelector('.item-cell .combo-input');
                if (!el) return;
                el.focus();
                el.setSelectionRange(el.value.length, el.value.length);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              }, 0);
            }
          },
        });
        picker.input.addEventListener('blur', () => {
          // Typed an exact existing name without picking it: pick it.
          if (!line.itemId && line.name.trim()) {
            const exact = items.find((it) => norm(it.name) === norm(line.name));
            if (exact) { fillFromItem(line, exact); afterLineChange(i, false); }
          }
        });
        itemCell = h('td', { class: 'item-cell' + (line.name && !line.itemId ? ' needs-item' : '') }, picker);
      } else {
        itemCell = h('td', { class: 'item-cell' }, line.name);
      }

      const num = (field, label, extra = {}) => {
        const el = ink(field === 'rate' ? pretty(line[field]) : line[field], (v) => { line[field] = v; },
          { class: 'ink num', inputmode: 'decimal', 'aria-label': `${label} line ${i + 1}`, dataset: { f: field }, ...extra });
        if (editable && field === 'rate') {
          el.addEventListener('focus', () => { el.value = line.rate || ''; el.select(); });
          el.addEventListener('blur', () => { el.value = pretty(line.rate); });
        }
        // Wide enough for what it holds, so large amounts are never cut.
        if (editable) {
          const size = () => { el.style.width = Math.max(field === 'discPct' ? 3 : 5, String(el.value).length + 1) + 'ch'; };
          size();
          el.addEventListener('input', size);
          el.addEventListener('blur', size);
          el.addEventListener('focus', size);
        }
        return el;
      };

      const tr = h('tr', { class: isBlank ? 'blank no-print' : null },
        h('td', { class: 'idx' }, isBlank ? '' : i + 1,
          editable && !isBlank ? iconButton({
            icon: 'x', label: `Remove line ${i + 1}`, title: 'Remove this line', danger: true, cls: 'rm-btn no-print',
            onClick: async () => {
              if (line.itemId || line.name.trim()) {
                if (!await confirmDialog(`Remove line ${i + 1}${line.name ? ` (${line.name})` : ''} from this invoice?`, { title: 'Remove line', okLabel: 'Remove line', danger: true })) return;
              }
              const at = lines.indexOf(line);
              if (at >= 0) lines.splice(at, 1);
              renderLines(); changed();
              // Focus the line that took its place (or the last one).
              const rows = [...tbody.rows].filter((r) => r.querySelector('.item-cell'));
              const row = rows[Math.min(Math.max(at, 0), rows.length - 1)];
              setTimeout(() => (row?.querySelector('.rm-btn') || row?.querySelector('.combo-input'))?.focus(), 0);
            },
          }) : null),
        itemCell,
        h('td', { class: 'code' }, isBlank ? '' : lockable(line, i, 'hsn', 'HSN/SAC', line.hsn, () => hsnEditor(line, i))),
        h('td', { class: 'code' }, isBlank ? '' : lockable(line, i, 'uom', 'unit', line.uom, () => unitSelect(line, i))),
        h('td', { class: 'num' }, isBlank ? '' : num('qty', 'Quantity')),
        h('td', { class: 'num' }, isBlank ? '' : num('rate', 'Rate')),
        out.amount,
        h('td', { class: 'num' }, isBlank ? '' : num('discPct', 'Discount percent', { placeholder: '0', class: 'ink num narrow' })),
        out.taxable,
        editable ? h('td', { class: 'num gst-col' }, isBlank ? '' : lockable(line, i, 'gstRate', 'GST %', line.gstRate === '' ? '' : line.gstRate + '%',
          () => gstSelect(line, i))) : null,
        out.r1, out.a1, out.r2, out.a2,
        out.total);
      tbody.append(tr);
      if (i === focusIndex) {
        const target = tr.querySelector(`[data-f="${focusField}"]`) || tr.querySelector('input');
        setTimeout(() => { target?.focus(); target?.select?.(); }, 0);
      }
    });
    tbody.append(fillerRow(inter));
    if (cellsReady) recompute(); // fill the computed cells of the new rows
  }
  let cellsReady = false;

  function afterLineChange(i, moveFocus = true) {
    if (editable && lines[lines.length - 1].itemId) lines.push(blankLine());
    renderLines(moveFocus ? i : -1, 'qty');
    changed();
  }

  const linesTable = h('table', { class: 'lines' }, thead, tbody, tfoot);

  // ---------- totals ----------
  const words = h('div', { class: 'words' });
  const sumBody = h('tbody');
  const discTop = h('tbody');
  const sumTop = h('tbody');
  const discInput = ink(pretty(bill.billDiscount), (v) => { bill.billDiscount = v; }, { class: 'ink num', inputmode: 'decimal', placeholder: '0.00', 'aria-label': 'Invoice discount in rupees' });
  if (editable) {
    discInput.addEventListener('focus', () => { discInput.value = bill.billDiscount || ''; discInput.select(); });
    discInput.addEventListener('blur', () => { discInput.value = pretty(bill.billDiscount); });
  }
  // Tax summary by HSN/SAC and rate (as on a standard tax invoice).
  const discCell = h('td', { class: 'num' });
  // Kept outside the rows that are rebuilt, so typing here never loses focus.
  discTop.append(h('tr', null, h('th', null, 'Less: invoice discount'), discCell));
  if (editable) discCell.append(discInput);

  function recompute() {
    const { interState, result } = computeFor({ ...bill, lines: realLines() }, company);
    if (interState !== lastInter) renderLines(); // CGST+SGST <-> IGST columns
    const real = realLines();
    const t = result.totals;

    real.forEach((l, k) => {
      const c = cellsOf.get(l);
      const r = result.lines[k];
      if (!c || !r) return;
      const rateBp = parseScaled(l.gstRate, 2) ?? 0n;
      c.amount.textContent = money(r.gross);
      c.taxable.textContent = money(r.taxable);
      if (interState) { c.r1.textContent = pct(rateBp); c.a1.textContent = money(r.igst); } else {
        c.r1.textContent = halfPct(rateBp); c.a1.textContent = money(r.cgst);
        c.r2.textContent = halfPct(rateBp); c.a2.textContent = money(r.sgst);
      }
      c.total.textContent = money(r.taxable + r.cgst + r.sgst + r.igst);
    });

    // TOTAL row. Quantities add up only when every line has the same unit.
    const units = new Set(real.map((l) => (l.uom || '').toUpperCase()));
    const qtys = real.map((l) => parseScaled(l.qty, 3));
    const qtyTotal = units.size === 1 && qtys.every((q) => q !== null)
      ? trim(formatScaled(qtys.reduce((a, b) => a + b, 0n), 3)) : '';
    clear(tfoot);
    tfoot.append(h('tr', null,
      h('td', { colspan: 4, class: 'total-label' }, 'TOTAL'),
      h('td', { class: 'num' }, qtyTotal), h('td'),
      h('td', { class: 'num' }, money(t.gross)),
      h('td'),
      h('td', { class: 'num' }, money(t.taxable)),
      editable ? h('td', { class: 'gst-col' }) : null,
      interState ? [h('td'), h('td', { class: 'num' }, money(t.igst))]
        : [h('td'), h('td', { class: 'num' }, money(t.cgst)), h('td'), h('td', { class: 'num' }, money(t.sgst))],
      h('td', { class: 'num strong' }, money(t.taxable + t.tax))));
    // Under reverse charge the tax is shown but not collected: say so on the TOTAL row.
    if (bill.reverseCharge && t.tax) tfoot.append(h('tr', { class: 'rcm-note' }, h('td', { colspan: colCount(interState) },
      `GST of ${money(t.tax)} is payable by the recipient under reverse charge and is not part of the amount payable (₹${money(t.total)}).`)));

    // Summary at the right: before tax, each tax by rate, after tax.
    clear(sumTop);
    clear(sumBody);
    const row = (label, value, cls = null) => h('tr', { class: cls }, h('th', null, label), h('td', { class: 'num' }, value));
    // Bill discount is no longer offered; older bills that have one still show it.
    const showDisc = t.billDiscount > 0n;
    discTop.hidden = !showDisc;
    if (!editable) discCell.textContent = '-' + money(t.billDiscount);
    const taxRows = [];
    for (const g of result.taxSummary) {
      if (g.gstBp === 0n) continue;
      if (interState) taxRows.push(row(`Add: IGST ${pct(g.gstBp)}`, money(g.igst)));
      else {
        taxRows.push(row(`Add: CGST ${halfPct(g.gstBp)}`, money(g.cgst)));
        taxRows.push(row(`Add: SGST ${halfPct(g.gstBp)}`, money(g.sgst)));
      }
    }
    add(sumBody,
      row('Total amount before tax', money(t.taxable), 'strong'),
      taxRows,
      row('Total tax amount', money(t.tax)),
      t.roundOff ? row('Round off', (t.roundOff > 0n ? '+' : '-') + money(t.roundOff < 0n ? -t.roundOff : t.roundOff)) : null,
      row(bill.reverseCharge ? 'Total amount payable (GST paid by recipient)' : 'Total amount after tax', '₹' + money(t.total), 'grand'),
      bill.reverseCharge ? row('GST on reverse charge', money(t.reverseChargeTax)) : null);
    words.textContent = amountInWords(t.total);

    paintPos();

    const errs = [...real.flatMap((l, k) => lineProblems(l, k + 1)), ...result.errors];
    if (company && !company.gstin) errs.push(`${company.name} has no GSTIN. Add it to the company before generating the invoice: a tax invoice must show the supplier's GSTIN.`);
    // Rebuilt only when the messages change, so screen readers hear each once.
    // After a refused Generate, the full Generate list stays until all is fixed.
    const gen = genMode && editable ? genProblems(result, errs) : [];
    if (genMode && !gen.length) genMode = false;
    const shown = genMode ? gen : [...new Set(errs)];
    const errKey = (genMode ? 'gen\n' : '') + shown.join('\n');
    if (errKey !== lastErrKey) {
      lastErrKey = errKey;
      clear(errorsBox);
      errorsBox.setAttribute('role', 'status'); // live checks are announced politely
      errorsBox.hidden = !shown.length || !editable;
      if (genMode) errorsBox.append(h('strong', null, 'Cannot generate the invoice yet:'));
      errorsBox.append(h('ul', null, shown.map((e) => h('li', null, e))));
    }
    fitLines();
    lastCalc = { interState, result };
    if (editable) placeGuides();
    return { interState, result, errs };
  }
  let lastCalc = null;
  let lastErrKey = null;
  // The lines table always fits the paper: with large amounts the number
  // columns get tighter and smaller (never below 8px) and long descriptions wrap.
  function fitLines() {
    if (!linesTable.isConnected) return;
    linesTable.classList.remove('tight', 'tighter', 'tightest', 'tiniest');
    for (const c of ['tight', 'tighter', 'tightest', 'tiniest']) {
      if (linesTable.scrollWidth <= linesWrap.clientWidth + 0.5) break;
      linesTable.classList.add(c);
    }
  }

  // ---------- pages ----------
  // Rows that fit on each A4 page. The first page carries the full header,
  // later pages a short "continued" header. Every page but the last ends with
  // "Carried forward" subtotals and the next starts with "Brought forward".
  // Totals, amount in words, bank details and signatures sit on the last page,
  // with at least one line above them.
  function planPages(m) {
    const pages = [];
    let i = 0;
    let first = true;
    const n = m.rows.length;
    for (let guard = 0; guard < 500; guard++) {
      const avail = SHEET_INNER - (first ? m.top : m.cont + m.carry) - m.head;
      let restH = 0;
      for (let k = i; k < n; k++) restH += m.rows[k];
      if (restH + m.foot <= avail || i >= n) { pages.push({ from: i, to: n, last: true }); break; }
      let used = 0;
      let j = i;
      while (j < n && used + m.rows[j] + m.carry <= avail) { used += m.rows[j]; j++; }
      if (j === n) j = n - 1; // all rows fit but the totals do not: keep a line with the totals
      if (j <= i) j = Math.min(n, i + 1);
      pages.push({ from: i, to: j, last: false });
      i = j;
      first = false;
    }
    return pages;
  }

  function contHead() {
    return h('header', { class: 'cont-head' },
      h('div', null, h('b', null, company?.name || ''), company?.gstin ? h('span', { class: 'mono muted' }, '  GSTIN ' + company.gstin) : null),
      h('div', null, h('div', { class: 'cont-title' }, isDraft ? 'Draft (continued)' : 'Tax Invoice (continued)'),
        bill.customer?.name ? h('div', { class: 'muted' }, 'Bill to: ' + bill.customer.name) : null),
      h('div', { class: 'cont-no' }, h('span', { class: 'mono' }, bill.number || bill.draftNo || ''), h('span', { class: 'muted' }, `  ${fmtDate(bill.date)}`)));
  }

  function measure() {
    const tmp = contHead();
    paper.append(tmp);
    const cont = tmp.offsetHeight;
    tmp.remove();
    const rows = [...tbody.rows].filter((tr) => !tr.matches('.filler, .page-guide, .blank'));
    return {
      top: topBlocks.reduce((a, el) => a + el.offsetHeight, 0),
      cont,
      head: thead.offsetHeight,
      rows: rows.map((tr) => tr.offsetHeight),
      rowEls: rows,
      carry: tfoot.offsetHeight || 24,
      foot: tfoot.offsetHeight + bottomBlocks.reduce((a, el) => a + (el ? el.offsetHeight : 0), 0),
    };
  }

  // While editing: one long sheet, with a marked line wherever a new page
  // starts. The breaks come from laying the saved draft out exactly as it
  // prints (after each autosave), so they match the PDF.
  const pageCount = h('span', { class: 'muted page-count' });
  let plan = null;
  async function refreshPlan() {
    if (!editable || !bill.updatedAt) return;
    const out = await billPage(h('div'), { id: bill.id, readOnly: true });
    plan = out?.pages || null;
    placeGuides();
  }
  function placeGuides() {
    tbody.querySelectorAll('.page-guide').forEach((g) => g.remove());
    if (!plan) { pageCount.textContent = ''; return; }
    const pages = plan;
    pageCount.textContent = pages.length > 1 ? `${pages.length} pages` : '1 page';
    const rowEls = [...tbody.rows].filter((tr) => !tr.matches('.filler, .page-guide, .blank'));
    pages.slice(1).forEach((p, k) => {
      const before = rowEls[p.from];
      const guide = h('tr', { class: 'page-guide no-print' }, h('td', { colspan: colCount(lastInter) },
        h('span', null, `Page ${k + 2} starts here`),
        h('span', { class: 'muted' }, p.from >= rowEls.length ? ' (totals and signatures)' : ' (printed with a continued header and brought forward totals)')));
      if (before) tbody.insertBefore(guide, before);
      else tbody.insertBefore(guide, tbody.querySelector('.blank, .filler'));
    });
  }

  function carryRow(label, upto) {
    const { interState, result } = lastCalc;
    const ls = result.lines.slice(0, upto);
    const sum = (f) => ls.reduce((a, x) => a + x[f], 0n);
    const tax = sum('cgst') + sum('sgst') + sum('igst');
    return h('tr', { class: 'carry' },
      h('td', { colspan: 6, class: 'carry-label' }, label),
      h('td', { class: 'num' }, money(sum('gross'))),
      h('td'),
      h('td', { class: 'num' }, money(sum('taxable') + 0n)),
      interState ? [h('td'), h('td', { class: 'num' }, money(sum('igst')))]
        : [h('td'), h('td', { class: 'num' }, money(sum('cgst'))), h('td'), h('td', { class: 'num' }, money(sum('sgst')))],
      h('td', { class: 'num' }, money(sum('taxable') + tax)));
  }

  let builtPlan = null;
  // Invoices and PDFs: split into real A4 sheets.
  let tightness = '';
  function buildSheets() {
    const m = measure();
    // Every page uses the column widths the rows were measured with, so a row
    // never grows taller on its own page than it was measured.
    const probe = m.rowEls[0] || tbody.querySelector('.filler');
    const widths = probe ? [...probe.cells].map((c) => c.getBoundingClientRect().width) : [];
    const pages = planPages(m);
    builtPlan = pages;
    const n = pages.length;
    const cancelled = bill.status === 'cancelled';
    return pages.map((p, k) => {
      const sheet = h('article', { class: 'paper sheet' + (cancelled ? ' cancelled' : ''), 'aria-label': n > 1 ? `Invoice page ${k + 1} of ${n}` : 'Invoice' });
      if (cancelled) sheet.append(h('div', { class: 'stamp' }, 'CANCELLED'));
      else if (isDraft) sheet.append(h('div', { class: 'stamp draft-stamp' }, 'DRAFT'));
      if (k === 0) sheet.append(...topBlocks);
      else sheet.append(contHead());
      const tb = h('tbody');
      if (k > 0) tb.append(carryRow(`Brought forward from page ${k}`, p.from));
      m.rowEls.slice(p.from, p.to).forEach((tr) => tb.append(tr));
      tb.append(fillerRow(lastInter));
      if (!p.last) tb.append(carryRow(`Carried forward to page ${k + 2}`, p.to));
      const cols = widths.length ? h('colgroup', null, widths.map((w) => h('col', { style: `width:${w}px` }))) : null;
      const table = h('table', { class: 'lines' + tightness + (cols ? ' fixed' : '') }, cols, thead.cloneNode(true), tb, p.last ? tfoot : null);
      sheet.append(h('div', { class: 'lines-wrap' }, table));
      if (p.last) add(sheet, ...bottomBlocks);
      if (n > 1) sheet.append(h('div', { class: 'page-no' }, `Page ${k + 1} of ${n}`));
      return sheet;
    });
  }

  // Everything that stops Generate. After a refused Generate the list stays up
  // and shrinks as each problem is fixed, instead of going back to the live checks.
  function genProblems(result, errs) {
    const problems = [...errs];
    if (!company) problems.push('Choose the company this invoice is from (top of the page), or add one under Companies.');
    else if (!company.name || !company.state) problems.push(`Fill in the details of ${company.name || 'the company'} first (Companies page).`);
    if (!bill.customer) problems.push('Choose the bill to party.');
    if (bill.shipTo && !bill.shipTo.name) problems.push('Choose the ship to party, or tick "Same as bill to".');
    if (!bill.placeOfSupply) problems.push('Choose the place of supply.');
    if (!realLines().length) problems.push('Add at least one item.');
    realLines().forEach((l, k) => {
      if (!l.hsn) problems.push(`Line ${k + 1}: HSN/SAC code is missing.`);
      if (!l.uom) problems.push(`Line ${k + 1}: unit (UOM) is missing.`);
      if (l.gstRate === '') problems.push(`Line ${k + 1}: GST % is missing.`);
      else if (checkGstRate(l.gstRate)) problems.push(`Line ${k + 1}: ${checkGstRate(l.gstRate)}`);
      if (result.lines[k] && result.lines[k].gross === 0n) problems.push(`Line ${k + 1}: quantity and rate must be more than zero.`);
    });
    const fy = fiscalYear(bill.date);
    try { billNumber(company?.prefix, fy, 1); } catch (e) { problems.push(e.message); }
    return [...new Set(problems)];
  }
  let genMode = false;

  // ---------- actions ----------
  async function finalize() {
    if ((saveTimer || !bill.updatedAt) && !await saveDraft()) return;
    // The company may have been edited in another tab: never freeze old details.
    if (company) {
      const fresh = await getCompanyById(company.id);
      if (!fresh || (fresh.updatedAt || 0) !== (company.updatedAt || 0)) {
        toast(fresh ? `${fresh.name} was changed in another tab or window. Check the invoice with its latest details, then generate again.` : 'This company was deleted in another tab or window. Choose another company for this invoice.', 'error');
        billPage(root, { id: bill.id, focusTo: '.bill-id' });
        return;
      }
    }
    const { result, errs } = recompute();
    const problems = genProblems(result, errs);
    if (problems.length) {
      genMode = true;
      lastErrKey = 'gen\n' + problems.join('\n'); // the next keystroke rebuilds only if the list changed
      clear(errorsBox);
      errorsBox.setAttribute('role', 'alert');
      errorsBox.hidden = false;
      errorsBox.append(h('strong', null, 'Cannot generate the invoice yet:'), h('ul', null, problems.map((p) => h('li', null, p))));
      errorsBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!await confirmDialog(`Generate the invoice for ₹${money(result.totals.total)} from ${bill.draftNo}? It gets ${possessive(company.name)} next invoice number for ${fy}. After this the invoice is frozen: it can only be cancelled, and later changes to the company, customer or items do not change it.`, { title: 'Generate invoice', okLabel: 'Generate invoice' })) return;
    // Frozen copy of everything printed on the invoice.
    const final = structuredClone({
      ...bill, lines: realLines(), supplyDate: bill.supplyDate || bill.date, fy, status: 'final',
      company, terms: termsText(), summary: summaryOf(result), finalizedAt: Date.now(), updatedAt: Date.now(),
    });
    try {
      await db.finalizeBill(final, (seq) => billNumber(company.prefix, fy, seq));
    } catch (e) {
      toast(e.message, 'error');
      if (e instanceof db.StaleBill && e.stored) billPage(root, { id: bill.id, focusTo: '.bill-id' });
      return;
    }
    toast(`Invoice ${final.number} generated from ${final.draftNo}.`);
    if (drive.hasToken()) drive.backupNow().catch(() => {});
    history.replaceState(null, '', '#/invoices/' + final.id);
    billPage(root, { id: final.id, focusTo: '.tb-pdf' });
  }

  async function cancelBill() {
    if (!await confirmDialog(`Cancel invoice ${bill.number}? It stays in the list marked Cancelled and its number is not reused.`, { title: 'Cancel invoice', okLabel: 'Cancel invoice', cancelLabel: 'Keep invoice', danger: true })) return;
    try {
      await db.cancelInvoice(bill.id);
      toast(`Invoice ${bill.number} cancelled.`);
    } catch (e) { toast(e.message, 'error'); }
    billPage(root, { id: bill.id, focusTo: '.tb-pdf' });
  }

  async function deleteDraft() {
    if (!await confirmDialog(`Delete ${bill.draftNo}? This cannot be undone.`, { title: 'Delete draft', okLabel: 'Delete draft', cancelLabel: 'Keep', danger: true })) return;
    clearTimeout(saveTimer);
    flushEdits = null;
    localStorage.removeItem(pendingKey(bill.id));
    try {
      const n = await db.deleteDrafts([bill.id]);
      if (!n) { toast('This invoice is no longer a draft, so it was kept.', 'info'); billPage(root, { id: bill.id, focusTo: '.bill-id' }); return; }
    } catch (e) { toast(e.message, 'error'); return; }
    toast(`${bill.draftNo} deleted.`);
    location.hash = '#/invoices';
  }

  async function print() {
    if (editable && !await saveDraft()) return;
    if (!bill.updatedAt) { toast('Choose a customer or add an item first.', 'info'); return; }
    printBills([bill.id]);
  }

  const status = { draft: 'Draft', final: 'Invoice', cancelled: 'Cancelled' }[bill.status];
  draftIdBadge = h('span', { class: 'mono bill-id', tabindex: '-1' });
  paintIds();
  // Which company the bill is from. Changing it re-lays the bill out with that
  // company's details, terms (unless edited here) and invoice numbering.
  let companyPick = null;
  if (editable && companies.length) {
    companyPick = h('label', { class: 'co-pick' }, h('span', { class: 'muted' }, 'From'),
      h('select', {
        class: 'input', 'aria-label': 'Company this invoice is from',
        onChange: async (e) => {
          const to = e.target.value;
          const name = companies.find((c) => c.id === to)?.name;
          if (bill.updatedAt && !await confirmDialog(`Make this invoice from ${name}? The invoice switches to ${possessive(name)} details, bank details${bill.termsEdited ? '' : ', terms'} and invoice numbering.`, { title: 'Change company', okLabel: 'Change company' })) {
            e.target.value = bill.companyId; return;
          }
          bill.companyId = to;
          rememberCompany(to);
          if (!await saveDraft()) return;
          if (!bill.updatedAt) history.replaceState(null, '', `#/invoices/new?company=${encodeURIComponent(to)}` + (bill.customer?.id ? `&customer=${encodeURIComponent(bill.customer.id)}` : ''));
          await billPage(root, { ...(bill.updatedAt ? { id: bill.id } : { companyId: to, customerId: bill.customer?.id }), focusTo: '.co-pick select' });
        },
        title: [company?.name, company?.gstin].filter(Boolean).join(' - ') || null,
      }, companies.map((c) => h('option', { value: c.id, selected: c.id === bill.companyId },
        companies.filter((o) => squashName(o.name) === squashName(c.name)).length > 1 ? `${c.name} · ${c.gstin || 'Unregistered'}` : c.name))));
  } else if (editable) {
    companyPick = h('a', { class: 'btn', href: '#/companies/new' }, icon('plus'), 'Add a company first');
  }
  // Shown once the draft is saved (there is nothing to delete before that).
  delBtn = editable ? iconButton({ icon: 'trash', label: 'Delete draft', title: 'Delete this draft', danger: true, cls: 'tb-del', onClick: deleteDraft }) : null;
  if (delBtn) delBtn.hidden = !bill.updatedAt;
  // Left: where you are and its state. Right: what you can do, main action last.
  const toolbar = h('div', { class: 'bill-toolbar no-print' },
    h('a', { href: '#/invoices', class: 'btn' }, icon('back'), 'Invoices'),
    draftIdBadge,
    h('span', { class: 'badge ' + ({ draft: 'outline', final: 'ok', cancelled: 'danger' }[bill.status]) }, h('span', { class: 'dot' }), status),
    h('span', { class: 'tb-state' }, saveState, pageCount),
    h('div', { class: 'tb-acts' },
      companyPick,
      editable ? h('button', { class: 'btn', type: 'button', onClick: async () => { if (await saveDraft()) toast('Draft saved.'); } }, icon('save'), 'Save draft') : null,
      h('button', { class: 'btn tb-pdf', type: 'button', onClick: print }, icon('download'), 'Download PDF'),
      delBtn,
      !editable ? h('a', { class: 'btn', href: '#/invoices/new?duplicate=' + bill.id }, icon('copy'), 'Duplicate') : null,
      bill.status === 'final' ? h('button', { class: 'btn danger-text', type: 'button', onClick: cancelBill }, icon('ban'), 'Cancel invoice') : null,
      editable ? h('button', { class: 'btn primary', type: 'button', onClick: finalize }, icon('invoice'), 'Generate invoice') : null));

  const notes = editable
    ? h('textarea', { class: 'ink notes', rows: 2, placeholder: 'Notes for this invoice (optional)', 'aria-label': 'Notes', onInput: (e) => { bill.notes = e.target.value; scheduleSave(); } }, bill.notes || '')
    : (bill.notes ? h('div', { class: 'pre' }, bill.notes) : null);

  // Terms start as the company's terms; this bill can change its own copy.
  const termsBox = h('div', { class: 'terms' });
  function paintTerms(open = false) {
    clear(termsBox);
    if (editable && open) {
      const ta = h('textarea', {
        class: 'ink terms-edit', rows: 4, maxlength: 1000, 'aria-label': 'Terms and conditions for this invoice',
        onInput: (e) => { bill.terms = e.target.value; bill.termsEdited = true; scheduleSave(); if (useBtn) useBtn.hidden = termsText() === company.terms; },
      }, termsText());
      const useBtn = company?.terms ? h('button', {
        type: 'button', class: 'btn sm', hidden: termsText() === company.terms,
        onClick: async () => {
          if (!await confirmDialog('Replace the terms you wrote for this invoice with the company terms?', { title: 'Use company terms', okLabel: 'Replace terms', danger: true })) return;
          bill.terms = company.terms; bill.termsEdited = false; scheduleSave(); paintTerms(true);
        },
      }, icon('undo', 14), 'Use company terms') : null;
      add(termsBox, ta,
        h('div', { class: 'terms-acts no-print' },
          h('button', { type: 'button', class: 'btn sm', onClick: () => { paintTerms(false); termsBox.querySelector('.terms-btn')?.focus(); } }, icon('check', 14), 'Done'),
          useBtn));
      setTimeout(() => ta.focus(), 0);
      return;
    }
    add(termsBox,
      termsText() ? h('div', { class: 'pre small' }, termsText()) : h('div', { class: 'muted small no-print' }, 'No terms. Add default terms to the company, or edit here.'),
      editable ? h('button', { type: 'button', class: 'btn sm terms-btn no-print', onClick: () => paintTerms(true) }, icon('edit', 14), 'Edit terms for this invoice') : null);
  }
  paintTerms();

  const bank = h('div', { class: 'cell bank' },
    h('div', { class: 'cell-title' }, 'Bank details'),
    company?.bankHolder ? kv('Account name', company.bankHolder) : null,
    company?.bankName ? kv('Bank name', company.bankName) : null,
    company?.bankAccount ? kv('Account no.', h('span', { class: 'mono' }, company.bankAccount)) : null,
    company?.bankIfsc ? kv('IFSC', h('span', { class: 'mono' }, company.bankIfsc)) : null,
    company?.bankBranch ? kv('Branch', company.bankBranch) : null,
    company?.upi ? kv('UPI', company.upi) : null,
    !company?.bankAccount && !company?.upi ? h('div', { class: 'muted no-print' }, 'No bank details. ', h('a', { href: companyHref }, 'Add them to the company'), '.') : null,
    h('div', { class: 'cell-title sub' }, 'Terms & conditions'),
    termsBox,
    notes ? [h('div', { class: 'cell-title sub' }, 'Notes'), notes] : null);

  const linesWrap = h('div', { class: 'lines-wrap' }, linesTable);
  const topBlocks = [head, gstinBand, titleBand, details, parties].filter(Boolean);
  const bottomBlocks = [
    h('section', { class: 'grid-sum' },
      h('div', { class: 'cell' }, h('div', { class: 'cell-title' }, 'Total invoice amount in words'), words),
      h('div', { class: 'cell flush' }, h('table', { class: 'totals' }, sumTop, discTop, sumBody))),
    h('section', { class: 'grid-sign' },
      bank,
      h('div', { class: 'cell checked' }, h('div', { class: 'sign-space' }), h('div', { class: 'sign-label' }, 'Checked by')),
      h('div', { class: 'cell signatory' },
        h('div', { class: 'certify' }, 'Certified that the particulars given above are true and correct.'),
        h('div', { class: 'for-co' }, 'For ', company?.name || ''),
        h('div', { class: 'sign-space' }),
        company?.signatory ? h('div', { class: 'sign-name' }, company.signatory) : null,
        h('div', { class: 'sign-label' }, 'Authorised Signatory'))),
    company?.jurisdiction ? h('div', { class: 'jurisdiction' }, `(Subject to ${company.jurisdiction} jurisdiction)`) : null,
  ].filter(Boolean);

  const paper = h('article', { class: 'paper' + (bill.status === 'cancelled' ? ' cancelled' : ''), 'aria-label': 'Invoice' },
    bill.status === 'cancelled' ? h('div', { class: 'stamp' }, 'CANCELLED') : null,
    ...topBlocks,
    linesWrap,
    ...bottomBlocks,
  );

  if (!editable) {
    // Lay out once off screen to measure, then cut into A4 sheets.
    const host = h('div', { class: 'measure-host' }, paper);
    document.body.append(host);
    renderLines();
    recompute();
    cellsReady = true;
    fitLines();
    tightness = ['tight', 'tighter', 'tightest', 'tiniest'].filter((c) => linesTable.classList.contains(c)).map((c) => ' ' + c).join('');
    const sheets = buildSheets();
    pageCount.textContent = sheets.length > 1 ? `${sheets.length} pages` : '';
    host.remove();
    const stack = h('div', { class: 'paper-scroll' }, h('div', { class: 'sheets' }, sheets));
    root.replaceChildren(...(readOnly ? [stack] : [toolbar, stack]));
    if (focusTo) setTimeout(() => root.querySelector(focusTo)?.focus(), 0);
    return { pages: builtPlan };
  }
  root.replaceChildren(toolbar, errorsBox, h('div', { class: 'paper-scroll' }, paper));
  flushEdits = () => {
    if (!saveTimer || !root.isConnected) return;
    if (!bill.updatedAt && !bill.customer && !realLines().length) return;
    const snap = { ...bill, lines: realLines().map((l) => ({ ...l })), fy: fiscalYear(bill.date) };
    try { localStorage.setItem(pendingKey(bill.id), JSON.stringify({ base: bill.updatedAt || 0, bill: snap })); } catch { /* storage full */ }
    // A new draft reopens by its id after a reload.
    if (!bill.updatedAt) history.replaceState(null, '', '#/invoices/' + bill.id);
    saveDraft().then((ok) => { if (ok) localStorage.removeItem(pendingKey(bill.id)); }).catch(() => {});
  };
  renderLines();
  cellsReady = true;
  recompute();
  refreshPlan();
  if (restored) { toast('Restored edits that were not saved when the page closed.', 'info'); scheduleSave(); }
  if (generate && editable) {
    history.replaceState(null, '', '#/invoices/' + bill.id);
    setTimeout(finalize, 0);
  } else if (focusTo) setTimeout(() => root.querySelector(focusTo)?.focus(), 0);
  else if (editable && !bill.customer) setTimeout(() => billPicker.input.focus(), 0);
  else if (editable) focusNextLine();
}

// Download as PDF: renders each bill read-only into a hidden print area and
// opens the print dialog once (choose "Save as PDF"). Several bills print as
// one PDF, one bill per page.
export async function printBills(ids) {
  const host = h('div', { class: 'print-host' });
  document.body.append(host);
  const old = document.title;
  try {
    await whileLoading(async () => {
      const copies = printCopies();
      for (const id of ids) for (const copy of copies) {
        const page = h('div', { class: 'print-page' });
        host.append(page);
        await billPage(page, { id, readOnly: true, copy });
      }
      await Promise.all([...host.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((ok) => { img.onload = ok; img.onerror = ok; }))));
    }, { label: ids.length > 1 ? `Preparing ${ids.length} PDFs...` : 'Preparing PDF...' });
    if (ids.length === 1) {
      const b = await db.get('bills', ids[0]);
      document.title = (b?.number || b?.draftNo || 'Invoice').replace(/\//g, '-');
    } else document.title = `Invoices (${ids.length})`;
    document.body.classList.add('print-mode');
    window.print();
  } finally {
    document.title = old;
    document.body.classList.remove('print-mode');
    host.remove();
  }
}
