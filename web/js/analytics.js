// Analytics for one company: what was billed, by period, item and customer
// state. Counts generated invoices only (drafts and cancelled invoices are
// left out) and uses the amounts frozen on each invoice.
//
// Every chart is clickable: a period, item or state narrows the invoice table
// at the bottom, and each chart has a table view with the same numbers.
import { h, add, clear, dataTable, downloadBlob, toCSV, toast } from './ui.js';
import { icon } from './icons.js';
import * as db from './db.js';
import { money } from './calc.js';
import { stateName } from './gst.js';
import { computeFor, printBills } from './billEditor.js';
import { listCompanies, defaultCompanyId } from './company.js';

const PERIODS = [['day', 'Daily'], ['week', 'Weekly'], ['fortnight', 'Biweekly'], ['month', 'Monthly'], ['quarter', 'Quarterly'], ['year', 'Yearly']];
const RANGES = [
  ['this-month', 'This month'], ['last-month', 'Last month'], ['this-quarter', 'This quarter'], ['last-90', 'Last 90 days'],
  ['this-fy', 'This financial year'], ['last-fy', 'Last financial year'], ['last-12m', 'Last 12 months'], ['all', 'All time'], ['custom', 'Custom dates'],
];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TOP = 10; // rows per bar chart; the rest fold into "Other"

// ---------- dates (yyyy-mm-dd, computed in UTC so time zones never shift a day) ----------
const toD = (s) => new Date(s + 'T00:00:00Z');
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = toD(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const today = () => { const n = new Date(); return iso(new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()))); };
const monday = (s) => { const d = toD(s); return addDays(s, -((d.getUTCDay() + 6) % 7)); };
const fyStartYear = (s) => { const [y, m] = s.split('-').map(Number); return m >= 4 ? y : y - 1; };
const fyLabel = (y) => `${String(y).slice(2)}-${String(y + 1).slice(2)}`;
const short = (s) => { const [y, m, d] = s.split('-').map(Number); return `${d} ${MONTHS[m - 1]}${y !== Number(today().slice(0, 4)) ? ' ' + String(y).slice(2) : ''}`; };
const fmtDate = (s) => (s ? s.split('-').reverse().join('-') : '');

function rangeFor(kind, first, last) {
  const t = today();
  const [y, m] = t.split('-').map(Number);
  const monthStart = (yy, mm) => iso(new Date(Date.UTC(yy, mm - 1, 1)));
  const monthEnd = (yy, mm) => iso(new Date(Date.UTC(yy, mm, 0)));
  const fy = fyStartYear(t);
  switch (kind) {
    case 'this-month': return [monthStart(y, m), t];
    case 'last-month': return m === 1 ? [monthStart(y - 1, 12), monthEnd(y - 1, 12)] : [monthStart(y, m - 1), monthEnd(y, m - 1)];
    case 'this-quarter': { const q0 = [4, 4, 4, 1, 1, 1, 4, 4, 4, 7, 7, 7][m - 1]; return [monthStart(m < q0 ? y - 1 : y, q0 === 1 ? 1 : q0), t]; }
    case 'last-90': return [addDays(t, -89), t];
    case 'this-fy': return [`${fy}-04-01`, t];
    case 'last-fy': return [`${fy - 1}-04-01`, `${fy}-03-31`];
    case 'last-12m': return [iso(new Date(Date.UTC(y, m - 12, 1))), t]; // this month and the 11 before
    case 'all': return [first || t, last && last > t ? last : t];
    default: return null;
  }
}

// The bucket a date falls in, and its label. Weeks start on Monday; biweekly
// buckets count two weeks from the Monday of the range start; quarters and
// years follow the Indian financial year (April to March).
function bucketOf(s, period, anchor) {
  const [y, m] = s.split('-').map(Number);
  switch (period) {
    case 'day': return { key: s, label: short(s), start: s };
    case 'week': { const w = monday(s); return { key: w, label: 'Wk ' + short(w), start: w }; }
    case 'fortnight': {
      const a = monday(anchor);
      const n = Math.floor((toD(s) - toD(a)) / (14 * 864e5));
      const st = addDays(a, n * 14);
      return { key: st, label: `${short(st)} – ${short(addDays(st, 13))}`, start: st };
    }
    case 'month': return { key: s.slice(0, 7), label: `${MONTHS[m - 1]} ${String(y).slice(2)}`, start: s.slice(0, 7) + '-01' };
    case 'quarter': {
      const fy = fyStartYear(s);
      const q = m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4;
      return { key: `${fy}-Q${q}`, label: `Q${q} ${fyLabel(fy)}`, start: s };
    }
    default: { const fy = fyStartYear(s); return { key: String(fy), label: 'FY ' + fyLabel(fy), start: `${fy}-04-01` }; }
  }
}

// Every bucket between two dates, in order, so empty periods show as gaps.
function bucketsBetween(from, to, period) {
  const out = new Map();
  const step = period === 'day' ? 1 : period === 'week' || period === 'fortnight' ? 7 : 1;
  for (let s = from, guard = 0; s <= to && guard < 20000; s = addDays(s, step), guard++) {
    const b = bucketOf(s, period, from);
    if (!out.has(b.key)) out.set(b.key, { ...b, taxable: 0, tax: 0, bills: new Set() });
  }
  return out;
}

// ---------- money ----------
const P = (big) => Number(big); // paise as a Number (exact up to 9e15 paise)
const rupees = (p) => '₹' + money(BigInt(Math.round(p)));
// Indian compact form for axes and tiles: 950, 12.5K, 3.4L, 1.2Cr.
function compact(p) {
  const r = p / 100;
  const a = Math.abs(r);
  const f = (v, u) => `₹${(Math.round(v * 10) / 10).toLocaleString('en-IN')}${u}`;
  // Thresholds allow for rounding, so 99,960 reads 1L, not 100K.
  if (a >= 99.95e5) return f(r / 1e7, 'Cr');
  if (a >= 99.95e3) return f(r / 1e5, 'L');
  if (a >= 999.5) return f(r / 1e3, 'K');
  return '₹' + Math.round(r).toLocaleString('en-IN');
}
function niceTicks(max) {
  if (max <= 0) return [0, 100];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw);
  const ticks = [];
  for (let v = 0; v < max + step * 0.999; v += step) ticks.push(v);
  return ticks;
}

// ---------- the page ----------
const state = { companyId: null, range: 'this-fy', from: '', to: '', period: 'month', customer: '', item: '', cstate: '', rc: '', pick: null };

export async function analyticsPage(root) {
  const companies = await listCompanies();
  root.replaceChildren(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Analytics'),
    h('p', null, 'What each company billed. Counts generated invoices only: drafts and cancelled invoices are left out.'))));
  if (!companies.length) {
    add(root, h('div', { class: 'empty-state card' }, h('p', null, 'Add a company and generate invoices to see analytics.'),
      h('a', { class: 'btn primary', href: '#/companies/new' }, icon('plus'), 'Add company')));
    return;
  }
  if (!companies.some((c) => c.id === state.companyId)) state.companyId = await defaultCompanyId() || companies[0].id;

  const allBills = (await db.all('bills')).filter((b) => b.status === 'final');
  const customers = new Map((await db.all('customers')).map((c) => [c.id, c]));

  // Line facts for the chosen company: one entry per invoice line.
  let facts = [];
  let firstDate = '';
  let lastDate = '';
  function loadCompany() {
    facts = [];
    for (const b of allBills.filter((x) => x.companyId === state.companyId)) {
      let res;
      try { res = computeFor(b, b.company).result; } catch { continue; }
      b.lines.forEach((l, k) => {
        const r = res.lines[k];
        if (!r) return;
        facts.push({
          bill: b, date: b.date, itemKey: l.itemId || 'name:' + (l.name || '').trim().toLowerCase(), itemName: l.name || 'Unnamed item',
          custKey: b.customer?.id || 'name:' + (b.customer?.name || ''), custName: b.customer?.name || 'No customer',
          st: b.customer?.state || '', rc: !!b.reverseCharge,
          taxable: P(r.taxable), tax: P(r.cgst + r.sgst + r.igst),
        });
      });
    }
    firstDate = facts.reduce((m, f) => (!m || f.date < m ? f.date : m), '');
    lastDate = facts.reduce((m, f) => (f.date > m ? f.date : m), '');
  }
  loadCompany();

  // ---------- filter row ----------
  const sel = (label, options, value, onChange, cls = '') => {
    const s = h('select', { class: 'input', 'aria-label': label, onChange: (e) => onChange(e.target.value) },
      options.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
    return h('label', { class: 'af ' + cls }, h('span', { class: 'af-label' }, label), s);
  };
  const dateIn = (label, value, onChange) => h('label', { class: 'af af-date' }, h('span', { class: 'af-label' }, label),
    h('input', { class: 'input', type: 'date', value, 'aria-label': label, onChange: (e) => onChange(e.target.value) }));

  const filters = h('div', { class: 'an-filters', role: 'group', 'aria-label': 'Analytics filters' });
  const tiles = h('div', { class: 'an-tiles' });
  const charts = h('div', { class: 'an-charts' });
  const drill = h('section', { class: 'an-drill' });
  add(root, filters, tiles, charts, drill);

  function setRange(kind) {
    state.range = kind;
    const r = rangeFor(kind, firstDate, lastDate);
    if (r) [state.from, state.to] = r;
  }
  if (!state.from) setRange(state.range);

  function paintFilters() {
    const opts = (map) => [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    const custOpts = new Map(); const itemOpts = new Map(); const stOpts = new Map();
    for (const f of facts) {
      custOpts.set(f.custKey, customers.get(f.bill.customer?.id)?.name || f.custName);
      itemOpts.set(f.itemKey, f.itemName);
      if (f.st) stOpts.set(f.st, stateName(f.st));
    }
    // A filter value that no longer exists (other company) is dropped.
    if (state.customer && !custOpts.has(state.customer)) state.customer = '';
    if (state.item && !itemOpts.has(state.item)) state.item = '';
    if (state.cstate && !stOpts.has(state.cstate)) state.cstate = '';
    clear(filters);
    add(filters,
      sel('Company', companies.map((c) => [c.id, c.name + (companies.filter((o) => o.name === c.name).length > 1 ? ` · ${c.gstin || 'Unregistered'}` : '')]), state.companyId, (v) => {
        state.companyId = v; state.pick = null; loadCompany(); if (state.range === 'all') setRange('all'); refresh();
      }, 'af-wide'),
      sel('Time range', RANGES, state.range, (v) => { if (v !== 'custom') setRange(v); else state.range = 'custom'; state.pick = null; refresh(); }),
      dateIn('From', state.from, (v) => { if (v) { state.from = v; state.range = 'custom'; state.pick = null; refresh(); } }),
      dateIn('To', state.to, (v) => { if (v) { state.to = v; state.range = 'custom'; state.pick = null; refresh(); } }),
      sel('Period', PERIODS, state.period, (v) => { state.period = v; state.pick = null; refresh(); }),
      sel('Customer', [['', 'All customers'], ...opts(custOpts)], state.customer, (v) => { state.customer = v; state.pick = null; refresh(); }, 'af-wide'),
      sel('Item', [['', 'All items'], ...opts(itemOpts)], state.item, (v) => { state.item = v; state.pick = null; refresh(); }, 'af-wide'),
      sel('Customer state', [['', 'All states'], ...opts(stOpts)], state.cstate, (v) => { state.cstate = v; state.pick = null; refresh(); }),
      sel('Reverse charge', [['', 'All'], ['yes', 'Yes'], ['no', 'No']], state.rc, (v) => { state.rc = v; state.pick = null; refresh(); }),
      h('button', { type: 'button', class: 'btn an-reset', onClick: () => {
        Object.assign(state, { customer: '', item: '', cstate: '', rc: '', pick: null, period: 'month' }); setRange('this-fy'); refresh();
      } }, 'Reset filters'));
  }

  // Facts inside the filters (before any chart pick).
  function filtered() {
    let { from, to } = state;
    if (from > to) [from, to] = [to, from];
    return facts.filter((f) => f.date >= from && f.date <= to
      && (!state.customer || f.custKey === state.customer)
      && (!state.item || f.itemKey === state.item)
      && (!state.cstate || f.st === state.cstate)
      && (!state.rc || f.rc === (state.rc === 'yes')));
  }

  // ---------- aggregation ----------
  function groupBy(list, keyOf, labelOf) {
    const m = new Map();
    for (const f of list) {
      const k = keyOf(f);
      const g = m.get(k) || { key: k, label: labelOf(f), taxable: 0, tax: 0, bills: new Set(), lines: 0 };
      g.taxable += f.taxable; g.tax += f.tax; g.bills.add(f.bill.id); g.lines += 1;
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => (b.taxable + b.tax) - (a.taxable + a.tax));
  }
  const fold = (rows) => {
    if (rows.length <= TOP) return rows;
    const rest = rows.slice(TOP - 1);
    const other = { key: '__other', label: `Other (${rest.length})`, taxable: 0, tax: 0, bills: new Set(), lines: 0, keys: rest.map((r) => r.key) };
    for (const r of rest) { other.taxable += r.taxable; other.tax += r.tax; other.lines += r.lines; r.bills.forEach((b) => other.bills.add(b)); }
    return [...rows.slice(0, TOP - 1), other];
  };

  // ---------- charts ----------
  const tip = h('div', { class: 'viz-tip', role: 'status', hidden: true });
  document.body.append(tip);
  const showTip = (target, title, g) => {
    clear(tip);
    add(tip,
      h('div', { class: 'vt-total' }, rupees(g.taxable + g.tax)),
      h('div', { class: 'vt-title' }, title),
      h('div', { class: 'vt-row' }, h('i', { class: 'vt-key s1' }), h('b', null, rupees(g.taxable)), ' taxable amount'),
      h('div', { class: 'vt-row' }, h('i', { class: 'vt-key s2' }), h('b', null, rupees(g.tax)), ' tax'),
      h('div', { class: 'vt-row muted' }, `${g.bills.size} invoice${g.bills.size === 1 ? '' : 's'}`));
    tip.hidden = false;
    const r = target.getBoundingClientRect();
    const tw = tip.offsetWidth; const th = tip.offsetHeight;
    let x = r.left + r.width / 2 - tw / 2;
    x = Math.max(8, Math.min(x, innerWidth - tw - 8));
    let y = r.top - th - 8;
    if (y < 8) y = r.bottom + 8;
    tip.style.left = x + scrollX + 'px';
    tip.style.top = y + scrollY + 'px';
  };
  const hideTip = () => { tip.hidden = true; };

  const legend = () => h('div', { class: 'viz-legend', 'aria-hidden': 'true' },
    h('span', null, h('i', { class: 'vl-key s1' }), 'Taxable amount'), h('span', null, h('i', { class: 'vl-key s2' }), 'Tax'));

  // A chart card: title, legend, the chart, and a table view of the same numbers.
  function card(title, sub, chartEl, tableRows, firstCol) {
    const tableBox = h('div', { class: 'viz-table', hidden: true });
    const toggle = h('button', { type: 'button', class: 'btn sm', 'aria-expanded': 'false', onClick: () => {
      tableBox.hidden = !tableBox.hidden;
      toggle.setAttribute('aria-expanded', String(!tableBox.hidden));
      toggle.lastChild.textContent = tableBox.hidden ? 'Show table' : 'Show chart';
      chartEl.hidden = !tableBox.hidden;
    } }, icon('sheet', 14), h('span', null, 'Show table'));
    tableBox.append(h('table', { class: 'table viz-data' },
      h('thead', null, h('tr', null, h('th', null, firstCol), h('th', { class: 'num' }, 'Invoices'),
        tableRows.extra ? h('th', { class: 'num' }, tableRows.extra[0]) : null,
        h('th', { class: 'num' }, 'Taxable amount'), h('th', { class: 'num' }, 'Tax'), h('th', { class: 'num' }, 'Total'))),
      h('tbody', null, tableRows.rows.map((g) => h('tr', null,
        h('td', null, g.pickable === false ? g.label : h('button', { type: 'button', class: 'link-btn', onClick: () => g.pick() }, g.label)),
        h('td', { class: 'num' }, g.bills.size),
        tableRows.extra ? h('td', { class: 'num' }, tableRows.extra[1](g)) : null,
        h('td', { class: 'num' }, rupees(g.taxable)), h('td', { class: 'num' }, rupees(g.tax)), h('td', { class: 'num strong' }, rupees(g.taxable + g.tax)))))));
    return h('section', { class: 'card viz-card' },
      h('div', { class: 'viz-head' }, h('div', null, h('h2', { class: 'viz-title' }, title), sub ? h('p', { class: 'viz-sub' }, sub) : null),
        h('div', { class: 'viz-tools' }, legend(), toggle)),
      chartEl, tableBox);
  }

  const isPicked = (type, key) => state.pick && state.pick.type === type && state.pick.key === key;
  const pickFn = (type, g, label) => () => {
    state.pick = isPicked(type, g.key) ? null : { type, key: g.key, keys: g.keys, label };
    paintCharts(); paintDrill();
    if (state.pick) drill.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Stacked columns over time.
  function columnChart(groups, width) {
    const n = groups.length;
    const H = 280; const ml = 64; const mr = 10; const mt = 22; const mb = 30;
    const W = Math.max(320, width);
    const pw = W - ml - mr; const ph = H - mt - mb;
    const max = Math.max(0, ...groups.map((g) => g.taxable + g.tax));
    const ticks = niceTicks(max);
    const top = ticks[ticks.length - 1] || 1;
    const y = (v) => mt + ph - (v / top) * ph;
    const band = pw / Math.max(1, n);
    const bw = Math.max(2, Math.min(24, band * 0.62));
    const ns = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs = {}, ...kids) => { const e = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v); kids.forEach((k) => e.append(k)); return e; };
    const txt = (s) => document.createTextNode(s);
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'viz-svg', role: 'img', 'aria-label': 'Amount billed by period, taxable amount and tax' });
    for (const t of ticks) {
      svg.append(el('line', { x1: ml, x2: W - mr, y1: y(t), y2: y(t), class: 'viz-grid' }));
      svg.append(el('text', { x: ml - 8, y: y(t) + 4, class: 'viz-axis', 'text-anchor': 'end' }, txt(compact(t))));
    }
    const every = Math.max(1, Math.ceil(n * 64 / pw));
    const maxG = groups.reduce((m, g) => (!m || g.taxable + g.tax > m.taxable + m.tax ? g : m), null);
    groups.forEach((g, i) => {
      const cx = ml + band * i + band / 2;
      const x = cx - bw / 2;
      const empty = g.taxable + g.tax === 0;
      const gEl = el('g', {
        class: 'viz-col' + (state.pick?.type === 'period' ? (isPicked('period', g.key) ? ' on' : ' off') : '') + (empty ? ' empty' : ''),
        tabindex: empty ? null : '0', role: empty ? null : 'button',
        'aria-label': `${g.label}: ${rupees(g.taxable + g.tax)} billed, ${rupees(g.taxable)} taxable amount, ${rupees(g.tax)} tax, ${g.bills.size} invoices. Show these invoices.`,
        'aria-pressed': empty ? null : String(isPicked('period', g.key)),
      });
      gEl.append(el('rect', { x: ml + band * i, y: mt, width: band, height: ph, class: 'viz-hit' }));
      if (!empty) {
        const yT = y(g.taxable); const yAll = y(g.taxable + g.tax);
        const hT = mt + ph - yT; const hX = yT - yAll;
        const gap = g.tax > 0 && hX > 2.5 ? 2 : 0;
        const r = Math.min(4, bw / 2);
        // Rounded data end, square at the baseline.
        const bar = (x0, y0, w0, h0, round) => (round && h0 > r
          ? `M${x0},${y0 + h0}V${y0 + r}Q${x0},${y0} ${x0 + r},${y0}H${x0 + w0 - r}Q${x0 + w0},${y0} ${x0 + w0},${y0 + r}V${y0 + h0}Z`
          : `M${x0},${y0 + h0}V${y0}H${x0 + w0}V${y0 + h0}Z`);
        if (hT > 0) gEl.append(el('path', { d: bar(x, yT, bw, hT, !gap && hX < 0.5), class: 'viz-s1' }));
        if (hX >= 0.5) gEl.append(el('path', { d: bar(x, yAll, bw, Math.max(0.5, hX - gap), true), class: 'viz-s2' }));
        if (g === maxG && n <= 40) gEl.append(el('text', { x: cx, y: yAll - 6, class: 'viz-val', 'text-anchor': 'middle' }, txt(compact(g.taxable + g.tax))));
        gEl.addEventListener('pointerenter', () => showTip(gEl, g.label, g));
        gEl.addEventListener('pointerleave', hideTip);
        gEl.addEventListener('focus', () => showTip(gEl, g.label, g));
        gEl.addEventListener('blur', hideTip);
        const go = pickFn('period', g, g.label);
        gEl.addEventListener('click', go);
        gEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      }
      if (i % every === 0) svg.append(el('text', { x: cx, y: H - 10, class: 'viz-axis', 'text-anchor': 'middle' }, txt(g.label)));
      svg.append(gEl);
    });
    svg.append(el('line', { x1: ml, x2: W - mr, y1: mt + ph, y2: mt + ph, class: 'viz-base' }));
    return svg;
  }

  // Stacked horizontal bars, biggest first.
  function barChart(type, rows, aria) {
    const max = Math.max(1, ...rows.map((g) => g.taxable + g.tax));
    return h('div', { class: 'viz-bars', role: 'list', 'aria-label': aria },
      rows.map((g) => {
        const total = g.taxable + g.tax;
        const w = (total / max) * 100;
        const t = total ? (g.taxable / total) * 100 : 0;
        const go = pickFn(type, g, g.label);
        const b = h('button', {
          type: 'button', role: 'listitem',
          class: 'viz-bar' + (state.pick?.type === type ? (isPicked(type, g.key) ? ' on' : ' off') : ''),
          'aria-pressed': String(isPicked(type, g.key)),
          'aria-label': `${g.label}: ${rupees(total)} billed, ${rupees(g.taxable)} taxable amount, ${rupees(g.tax)} tax, ${g.bills.size} invoices. Show these invoices.`,
          onClick: go,
          onPointerenter: (e) => showTip(e.currentTarget.querySelector('.vb-track'), g.label, g),
          onPointerleave: hideTip, onFocus: (e) => showTip(e.currentTarget.querySelector('.vb-track'), g.label, g), onBlur: hideTip,
        },
        h('span', { class: 'vb-label', title: g.label }, g.label),
        h('span', { class: 'vb-track' }, h('span', { class: 'vb-fill', style: `width:${w}%` },
          g.taxable > 0 ? h('span', { class: 'vb-s1', style: `width:${t}%` }) : null,
          g.tax > 0 ? h('span', { class: 'vb-s2', style: `width:${100 - t}%` }) : null)),
        h('span', { class: 'vb-val' }, compact(total)));
        return b;
      }));
  }

  // ---------- painting ----------
  let lastList = [];
  function paintTiles(list) {
    const bills = new Set(list.map((f) => f.bill.id));
    const taxable = list.reduce((s, f) => s + f.taxable, 0);
    const tax = list.reduce((s, f) => s + f.tax, 0);
    const tile = (label, value, full) => h('div', { class: 'card an-stat' }, h('div', { class: 'an-stat-label' }, label),
      h('div', { class: 'an-stat-value', title: full }, value));
    clear(tiles);
    add(tiles,
      tile('Invoices', bills.size.toLocaleString('en-IN')),
      tile('Taxable amount', compact(taxable), rupees(taxable)),
      tile('Tax', compact(tax), rupees(tax)),
      tile('Total billed', compact(taxable + tax), rupees(taxable + tax)));
  }

  function paintCharts() {
    const list = lastList;
    hideTip();
    clear(charts);
    const width = Math.max(320, charts.clientWidth - 34);
    // 1. By period
    let { from, to } = state;
    if (from > to) [from, to] = [to, from];
    const buckets = bucketsBetween(from, to, state.period);
    for (const f of list) {
      const b = buckets.get(bucketOf(f.date, state.period, from).key);
      if (!b) continue;
      b.taxable += f.taxable; b.tax += f.tax; b.bills.add(f.bill.id);
    }
    const periodRows = [...buckets.values()];
    const tooMany = periodRows.length > 400;
    const empty = !list.length;
    const periodEl = empty ? h('div', { class: 'viz-empty' }, 'No invoices for these filters.')
      : tooMany ? h('div', { class: 'viz-empty' }, `${periodRows.length} periods are too many to draw. Choose a longer period or a shorter time range.`)
        : columnChart(periodRows, width);
    periodRows.forEach((g) => { g.pick = pickFn('period', g, g.label); });
    add(charts, card('Amount billed by period', `${PERIODS.find((p) => p[0] === state.period)[1]}, ${fmtDate(from)} to ${fmtDate(to)}`,
      h('div', { class: 'viz-plot' }, periodEl), { rows: periodRows.filter((g) => g.bills.size) }, 'Period'));

    // 2. Items by line value (quantities in different units cannot be added up; amounts can)
    const items = fold(groupBy(list, (f) => f.itemKey, (f) => f.itemName));
    items.forEach((g) => { g.pick = pickFn('item', g, g.label); });
    // 3. Customer state
    const states = fold(groupBy(list, (f) => f.st || '-', (f) => (f.st ? `${stateName(f.st)} (${f.st})` : 'State not set')));
    states.forEach((g) => { g.pick = pickFn('state', g, g.label); });
    add(charts, h('div', { class: 'an-pair' },
      card('Items by line value', 'Taxable amount and tax of each item\'s lines. Average line value in the table.',
        h('div', { class: 'viz-plot' }, empty ? h('div', { class: 'viz-empty' }, 'No invoices for these filters.') : barChart('item', items, 'Items by line value')),
        { rows: items, extra: ['Avg line value', (g) => rupees(g.lines ? g.taxable / g.lines : 0)] }, 'Item'),
      card('Customer state', 'Where the customers billed are registered.',
        h('div', { class: 'viz-plot' }, empty ? h('div', { class: 'viz-empty' }, 'No invoices for these filters.') : barChart('state', states, 'Amount billed by customer state')),
        { rows: states }, 'State')));
  }

  // Invoices behind the numbers: the filters plus whatever was clicked.
  function paintDrill() {
    let list = lastList;
    const p = state.pick;
    if (p) {
      const keys = p.keys ? new Set(p.keys) : new Set([p.key]);
      if (p.type === 'period') list = list.filter((f) => bucketOf(f.date, state.period, state.from <= state.to ? state.from : state.to).key === p.key);
      if (p.type === 'item') list = list.filter((f) => keys.has(f.itemKey));
      if (p.type === 'state') list = list.filter((f) => keys.has(f.st || '-'));
    }
    const byBill = new Map();
    for (const f of list) {
      const r = byBill.get(f.bill.id) || { id: f.bill.id, bill: f.bill, taxable: 0, tax: 0, lines: 0 };
      r.taxable += f.taxable; r.tax += f.tax; r.lines += 1;
      byBill.set(f.bill.id, r);
    }
    const rows = [...byBill.values()];
    const cust = (r) => r.bill.customer?.name || '';
    const exportCSV = (sel) => downloadBlob(new Blob([toCSV(
      ['Invoice No', 'Date', 'Customer', 'Customer GSTIN', 'Customer state', 'Reverse charge', 'Lines counted', 'Taxable value', 'Tax', 'Total'],
      sel.map((r) => [r.bill.number, fmtDate(r.bill.date), cust(r), r.bill.customer?.gstin || '', r.bill.customer?.state ? `${r.bill.customer.state}-${stateName(r.bill.customer.state)}` : '',
        r.bill.reverseCharge ? 'Y' : 'N', r.lines, (r.taxable / 100).toFixed(2), (r.tax / 100).toFixed(2), ((r.taxable + r.tax) / 100).toFixed(2)]),
    )], { type: 'text/csv' }), sel.length === 1 ? `invoice-${sel[0].bill.number.replace(/\//g, '-')}.csv` : 'analytics-invoices.csv');
    const open = (r) => { location.hash = '#/bills/' + r.id; };
    clear(drill);
    add(drill,
      h('div', { class: 'drill-head' },
        h('h2', { class: 'viz-title' }, 'Invoices'),
        p ? h('span', { class: 'chip' }, h('span', { class: 'muted' }, { period: 'Period', item: 'Item', state: 'State' }[p.type] + ': '), p.label,
          h('button', { type: 'button', class: 'chip-x', 'aria-label': `Show all invoices, not only ${p.label}`, title: 'Show all', onClick: () => { state.pick = null; paintCharts(); paintDrill(); } }, icon('x', 13)))
          : h('span', { class: 'muted small' }, 'Click a bar above to see the invoices behind it.')),
      dataTable({
        rows,
        noun: 'invoice',
        searchPlaceholder: 'Search invoices',
        emptyTitle: 'No invoices',
        emptyText: 'No generated invoices match these filters.',
        initialSort: { key: 'date', dir: 'desc' },
        rowLabel: (r) => r.bill.number,
        onRowOpen: open,
        columns: [
          { key: 'number', label: 'Invoice no.', nowrap: true, value: (r) => r.bill.number, render: (r) => h('span', { class: 'mono strong' }, r.bill.number) },
          { key: 'date', label: 'Date', nowrap: true, optional: 'narrow', value: (r) => r.bill.date + String(r.bill.finalizedAt || 0).padStart(15, '0'), searchText: (r) => fmtDate(r.bill.date), render: (r) => fmtDate(r.bill.date) },
          { key: 'customer', label: 'Customer', value: cust },
          { key: 'state', label: 'State', optional: true, value: (r) => (r.bill.customer?.state ? stateName(r.bill.customer.state) : '') },
          { key: 'taxable', label: 'Taxable', align: 'right', optional: true, value: (r) => r.taxable, searchText: () => '', render: (r) => money(BigInt(Math.round(r.taxable))) },
          { key: 'tax', label: 'Tax', align: 'right', optional: true, value: (r) => r.tax, searchText: () => '', render: (r) => money(BigInt(Math.round(r.tax))) },
          { key: 'total', label: 'Total', align: 'right', value: (r) => r.taxable + r.tax, searchText: (r) => money(BigInt(Math.round(r.taxable + r.tax))), render: (r) => h('span', { class: 'strong' }, money(BigInt(Math.round(r.taxable + r.tax)))) },
        ],
        rowActions: () => [
          { icon: 'view', label: 'View invoice', primary: true, onClick: open },
          { icon: 'download', label: 'Download PDF', onClick: (r) => printBills([r.id]) },
          { icon: 'sheet', label: 'Export CSV', onClick: (r) => exportCSV([r]) },
        ],
        bulkActions: [
          { icon: 'download', label: 'Download PDF', onClick: (sel) => printBills(sel.map((r) => r.id)) },
          { icon: 'sheet', label: 'Export CSV', onClick: exportCSV },
        ],
      }));
  }

  function refresh() {
    paintFilters();
    lastList = filtered();
    if (state.from > state.to) toast('The From date is after the To date, so they were swapped.', 'info');
    paintTiles(lastList);
    paintCharts();
    paintDrill();
  }
  refresh();

  // Charts follow the page width.
  let rt = null;
  const onResize = () => {
    if (!root.contains(charts)) { window.removeEventListener('resize', onResize); tip.remove(); return; }
    clearTimeout(rt); rt = setTimeout(paintCharts, 120);
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('hashchange', () => { hideTip(); if (!location.hash.startsWith('#/analytics')) tip.remove(); }, { once: true });
}
