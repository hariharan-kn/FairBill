// Local database in the browser (IndexedDB). One database per signed-in
// Google account, so two people sharing a computer never see each other's bills.

const STORES = ['meta', 'items', 'customers', 'bills', 'companies'];
const VERSION = 2;

// Version 1 had one company (meta "company") and invoice counters per year
// ("counter:26-27"). Version 2 keeps any number of companies, each with its
// own counters ("counter:<companyId>:26-27"), and every bill names its company.
// Works on a plain snapshot ({ meta, bills, companies }) so restores of old
// backups are moved over the same way.
export function upgradeSnapshot(data) {
  data.companies = data.companies || [];
  const old = (data.meta || []).find((m) => m.key === 'company');
  if (!old || !old.value) return data;
  const id = crypto.randomUUID();
  data.companies.push({ ...old.value, id, createdAt: old.value.createdAt || Date.now() });
  data.meta = data.meta.filter((m) => m.key !== 'company').map((m) => (/^counter:\d\d-\d\d$/.test(m.key) ? { key: 'counter:' + id + ':' + m.key.slice(8), value: m.value } : m));
  data.bills = (data.bills || []).map((b) => (b.companyId ? b : { ...b, companyId: id }));
  return data;
}
let db = null;
let user = '';

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function open(userKey) {
  if (db) db.close();
  user = userKey;
  const r = indexedDB.open('billdesk-' + userKey, VERSION);
  r.onupgradeneeded = (e) => {
    const d = r.result;
    for (const s of STORES) {
      if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: s === 'meta' ? 'key' : 'id' });
    }
    if (e.oldVersion >= 1 && e.oldVersion < 2) {
      // Move the single company over, inside the upgrade transaction.
      const tx = r.transaction;
      const stores = ['meta', 'bills', 'companies'].map((n) => tx.objectStore(n));
      const got = {};
      let left = 2;
      const done = () => {
        if (--left) return;
        const out = upgradeSnapshot({ meta: got.meta, bills: got.bills, companies: [] });
        stores[0].clear();
        for (const m of out.meta) stores[0].put(m);
        for (const b of out.bills) stores[1].put(b);
        for (const c of out.companies) stores[2].put(c);
      };
      stores[0].getAll().onsuccess = (ev) => { got.meta = ev.target.result; done(); };
      stores[1].getAll().onsuccess = (ev) => { got.bills = ev.target.result; done(); };
    }
  };
  db = await req(r);
}

function store(name, mode = 'readonly') {
  return db.transaction(name, mode).objectStore(name);
}

export const all = (name) => req(store(name).getAll());
export const get = (name, id) => req(store(name).get(id));
export async function del(name, id) {
  await req(store(name, 'readwrite').delete(id));
  markChanged();
}

export async function put(name, value) {
  await req(store(name, 'readwrite').put(value));
  markChanged();
  return value;
}

export async function delMany(name, ids) {
  const tx = db.transaction(name, 'readwrite');
  for (const id of ids) tx.objectStore(name).delete(id);
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  markChanged();
}

// Who the open database belongs to (for per-account browser settings).
export const userKey = () => user;

export function newId() {
  return crypto.randomUUID();
}

// meta helpers: company details, counters, backup state.
export async function getMeta(key, fallback = null) {
  const v = await get('meta', key);
  return v ? v.value : fallback;
}
export async function setMeta(key, value, { silent = false } = {}) {
  await req(store('meta', 'readwrite').put({ key, value }));
  if (!silent) markChanged();
}

// Bills can be open in several tabs. Every write checks the stored copy in
// the same transaction, so an old tab can never undo or delete an invoice.
export class StaleBill extends Error {
  constructor(stored, edited = false) {
    super(!stored ? 'This invoice was deleted in another tab or window.'
      : edited ? `${stored.draftNo || 'This draft'} was changed in another tab or window. Showing the latest version.`
        : `This invoice is now ${stored.number || stored.draftNo} (${stored.status === 'draft' ? 'draft' : stored.status === 'final' ? 'invoice' : 'cancelled'}) in another tab or window.`);
    this.stored = stored;
  }
}
// change(stored) returns the new value, or throws StaleBill to leave it as it is.
export function updateBill(id, change) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('bills', 'readwrite');
    const os = tx.objectStore('bills');
    let out;
    const g = os.get(id);
    g.onsuccess = () => {
      try { out = change(g.result || null); os.put(out); } catch (e) { tx.abort(); reject(e); }
    };
    tx.oncomplete = () => { markChanged(); resolve(out); };
    tx.onerror = () => reject(tx.error);
  });
}
// Save a draft only while it is still a draft (or new).
// `base` is the updatedAt this tab last loaded or saved: if the stored draft
// is newer, another tab edited it, and saving would silently undo that.
export const saveDraft = (bill, base) => updateBill(bill.id, (stored) => {
  if ((stored && stored.status !== 'draft') || (!stored && base)) throw new StaleBill(stored);
  if (stored && base && stored.updatedAt !== base) throw new StaleBill(stored, true);
  return bill;
});
// Delete only bills that are still drafts when deleting; returns how many.
export function deleteDrafts(ids) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('bills', 'readwrite');
    const os = tx.objectStore('bills');
    let n = 0;
    for (const id of ids) {
      const g = os.get(id);
      g.onsuccess = () => { if (g.result && g.result.status === 'draft') { os.delete(id); n++; } };
    }
    tx.oncomplete = () => { markChanged(); resolve(n); };
    tx.onerror = () => reject(tx.error);
  });
}
// Cancel only an invoice that is still issued.
export const cancelInvoice = (id) => updateBill(id, (stored) => {
  if (!stored || stored.status !== 'final') throw new StaleBill(stored);
  return { ...stored, status: 'cancelled', cancelledAt: Date.now(), updatedAt: Date.now() };
});
// Delete companies only while no bill uses them; returns how many.
export function deleteUnusedCompanies(ids) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['bills', 'companies'], 'readwrite');
    let n = 0;
    const g = tx.objectStore('bills').getAll();
    g.onsuccess = () => {
      const used = new Set(g.result.map((b) => b.companyId));
      for (const id of ids) if (!used.has(id)) { tx.objectStore('companies').delete(id); n++; }
    };
    tx.oncomplete = () => { markChanged(); resolve(n); };
    tx.onerror = () => reject(tx.error);
  });
}

// Finalizing takes the next number for the year inside one transaction,
// so two tabs can never give out the same bill number, and a bill that is
// already an invoice is never numbered again.
export function finalizeBill(bill, makeNumber) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['meta', 'bills', 'companies'], 'readwrite');
    const meta = tx.objectStore('meta');
    const bills = tx.objectStore('bills');
    let stale = false;
    const fail = (e) => { if (stale) return; stale = true; tx.abort(); reject(e); };
    const check = bills.get(bill.id);
    check.onsuccess = () => {
      if (check.result && check.result.status !== 'draft') fail(new StaleBill(check.result));
    };
    // The company may have been deleted in another tab since this bill was opened.
    if (bill.companyId) {
      const co = tx.objectStore('companies').get(bill.companyId);
      co.onsuccess = () => { if (!co.result) fail(new Error('This company was deleted in another tab or window. Choose another company for this invoice.')); };
    }
    // Numbers belong to the prefix, not the company: a company that takes over
    // a prefix (renamed or deleted company) continues its numbers, so the same
    // invoice number can never be issued twice. The highest number already
    // issued with this prefix is checked too.
    const probe = makeNumber(1);
    const head = probe.slice(0, probe.lastIndexOf('/') + 1); // "INV/26-27/"
    const keyP = 'counter:prefix:' + head;
    const got = {};
    let left = 2;
    const go = () => {
      if (--left || stale) return;
      try {
        const issued = got.bills.filter((b) => b.status !== 'draft' && (b.number || '').startsWith(head))
          .map((b) => Number(b.number.slice(head.length)) || 0);
        const next = Math.max(got.p, ...issued, 0) + 1;
        bill.number = makeNumber(next);
        bill.seq = next;
        meta.put({ key: keyP, value: next });
        bills.put(bill);
        result = bill;
      } catch (e) {
        tx.abort();
        reject(e);
      }
    };
    let result;
    const gp = meta.get(keyP);
    gp.onsuccess = () => { got.p = gp.result ? gp.result.value : 0; go(); };
    const ga = bills.getAll();
    ga.onsuccess = () => { got.bills = ga.result; go(); };
    tx.oncomplete = () => { markChanged(); resolve(result); };
    tx.onerror = () => reject(tx.error);
  });
}

// Drafts get their own running id (DRAFT-0001) the first time they are saved.
// Taken in one transaction so two tabs never share a draft id.
export function nextDraftNo() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('meta', 'readwrite');
    const meta = tx.objectStore('meta');
    let n;
    const g = meta.get('counter:draft');
    g.onsuccess = () => { n = (g.result ? g.result.value : 0) + 1; meta.put({ key: 'counter:draft', value: n }); };
    tx.oncomplete = () => resolve('DRAFT-' + String(n).padStart(4, '0'));
    tx.onerror = () => reject(tx.error);
  });
}

// Whole-database snapshot for backup and restore.
export async function exportAll() {
  const data = {};
  for (const s of STORES) data[s] = await all(s);
  data.meta = data.meta.filter((m) => !m.key.startsWith('backup:'));
  return { app: 'billdesk', version: VERSION, exportedAt: new Date().toISOString(), data };
}

// A backup must have the right shape before anything is replaced: every
// store a list of records, each with its key. Returns the record counts.
export function checkSnapshot(snapshot) {
  const bad = (why = '') => new Error(`This file is not a complete FairBill backup${why ? ` (${why})` : ''}, so nothing was changed.`);
  if (!snapshot || typeof snapshot !== 'object' || snapshot.app !== 'billdesk' || !snapshot.data || typeof snapshot.data !== 'object') throw new Error('This file is not a FairBill backup, so nothing was changed.');
  if (!Number.isInteger(snapshot.version) || snapshot.version < 1) throw bad('unknown version');
  if (snapshot.version > VERSION) throw new Error('This backup was made by a newer version of FairBill, so nothing was changed. Reload the page and try again.');
  const counts = {};
  for (const s of STORES) {
    const rows = snapshot.data[s];
    if (rows === undefined) { counts[s] = 0; continue; }
    if (!Array.isArray(rows)) throw bad();
    const key = s === 'meta' ? 'key' : 'id';
    const seen = new Set();
    for (const r of rows) {
      if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r[key] !== 'string' || !r[key] || seen.has(r[key])) throw bad();
      seen.add(r[key]);
    }
    counts[s] = rows.length;
  }
  if (!Array.isArray(snapshot.data.meta) || !Array.isArray(snapshot.data.bills)) throw bad();
  // The fields the app relies on must have the right types, or the lists and
  // the editor could not show the data after the restore.
  const str = (v) => typeof v === 'string';
  const optStr = (v) => v == null || typeof v === 'string';
  const named = (r) => str(r.name);
  for (const [s, ok, what] of [['companies', named, 'a company'], ['items', named, 'an item'], ['customers', named, 'a customer']]) {
    for (const r of snapshot.data[s] || []) if (!ok(r)) throw bad(`${what} has no name`);
  }
  const companyIds = new Set((snapshot.data.companies || []).map((c) => c.id));
  for (const b of snapshot.data.bills) {
    const ok = ['draft', 'final', 'cancelled'].includes(b.status)
      && Array.isArray(b.lines) && b.lines.every((l) => l && typeof l === 'object' && !Array.isArray(l))
      && optStr(b.companyId) && optStr(b.draftNo) && optStr(b.date)
      && (b.status === 'draft'
        ? (b.number == null || str(b.number)) && (!b.companyId || companyIds.has(b.companyId))
        : str(b.number) && !!b.number && b.company && typeof b.company === 'object' && str(b.company.name) && str(b.date));
    if (!ok) throw bad(`invoice ${str(b.number) && b.number ? b.number : str(b.draftNo) ? b.draftNo : b.id} is damaged`);
  }
  return counts;
}

// All or nothing: any failure aborts the transaction, so the data stays as it was.
export async function importAll(snapshot) {
  checkSnapshot(snapshot);
  const data = upgradeSnapshot({ ...snapshot.data });
  const tx = db.transaction(STORES, 'readwrite');
  const done = new Promise((res, rej) => {
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error || new Error('The backup could not be restored. Nothing was changed.'));
    tx.onabort = () => rej(tx.error || new Error('The backup could not be restored. Nothing was changed.'));
  });
  try {
    for (const s of STORES) {
      const os = tx.objectStore(s);
      os.clear();
      for (const row of data[s] || []) os.put(row);
    }
  } catch {
    tx.abort();
  }
  await done.catch((e) => { throw new Error('The backup could not be restored, so nothing was changed. ' + (e?.message || '')); });
  markChanged();
}

// Change tracking for the backup badge.
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); }
function markChanged() {
  localStorage.setItem('billdesk-dirty-' + user, String(Date.now()));
  for (const fn of listeners) fn();
}

export function lastChange() {
  return Number(localStorage.getItem('billdesk-dirty-' + user) || 0);
}
