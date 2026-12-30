// Small UI toolkit on top of Graphite UI: element builder, data table,
// form dialog, confirm, toast. User text is always set as text, never as HTML.

import { icon } from './icons.js';

export function h(tag, attrs, ...children) {
  const svg = tag === 'svg' || tag === 'path' || tag === 'polyline' || tag === 'circle';
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.setAttribute('class', v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'readOnly' || k === 'selected') el[k] = !!v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

// Appends children, skipping null/false and flattening arrays.
export function add(el, ...children) {
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

const chevron = () => h('svg', { class: 'sort-ico', width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': 'true' },
  h('polyline', { points: '2,6.5 5,3.5 8,6.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));

export function checkbox(attrs) {
  return h('label', { class: 'checkbox' }, h('input', { type: 'checkbox', ...attrs }));
}

// ---------- Data table: search, sort, pages, row actions, bulk actions ----------

function cmp(a, b) {
  if (a === b) return 0;
  if (a === null || a === undefined || a === '') return 1;
  if (b === null || b === undefined || b === '') return -1;
  if (typeof a === 'string' && typeof b === 'string') return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  return a < b ? -1 : 1;
}

// An icon button with a tooltip; the label is also its accessible name.
export function iconButton({ icon: name, label, onClick, danger, disabled, title, cls = '' }) {
  return h('button', {
    type: 'button', class: ('btn icon-act ' + (danger ? 'danger-text ' : '') + cls).trim(),
    'aria-label': label, title: title || label, disabled: !!disabled,
    onClick: (e) => { e.stopPropagation(); if (!disabled) onClick(e); },
  }, icon(name));
}

// "More actions" button (three dots) that opens a small menu of actions.
// items: [{ label, icon, onClick, danger, disabled, title, separator }]
let openMenu = null;
function closeMenu(refocus = false) {
  if (!openMenu) return;
  const { el, btn, off } = openMenu;
  openMenu = null;
  off();
  el.remove();
  btn.setAttribute('aria-expanded', 'false');
  if (refocus) btn.focus();
}
// items: an array, or a function that returns one when the menu opens.
// opts: content (the button's face, default three dots), cls, header() (a
// block shown above the items) and side: 'right' to open beside the button.
export function menuButton(items, label = 'More actions', { content = null, cls = 'btn icon-act more-btn', header = null, side = 'below' } = {}) {
  const btn = h('button', {
    type: 'button', class: cls, 'aria-label': label, title: label, 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    onClick: (e) => {
      e.stopPropagation();
      if (openMenu?.btn === btn) { closeMenu(); return; }
      closeMenu();
      show();
    },
  }, content || icon('more'));
  function show() {
    const list = (typeof items === 'function' ? items() : items).filter((i) => !i.hidden);
    const buttons = [];
    const el = h('div', { class: 'menu', role: 'menu', 'aria-label': label },
      header ? h('div', { class: 'menu-head', role: 'presentation' }, header()) : null,
      list.map((it) => {
        if (it.separator) return h('div', { class: 'menu-sep', role: 'separator' });
        const radio = typeof it.checked === 'boolean'; // one of a set: shows a tick on the chosen one
        const b = h('button', {
          type: 'button', role: radio ? 'menuitemradio' : 'menuitem', 'aria-checked': radio ? String(it.checked) : null,
          class: 'menu-item' + (it.danger ? ' danger' : '') + (radio ? ' has-check' : ''), disabled: !!it.disabled,
          title: it.disabled && it.title ? it.title : null, tabindex: '-1',
          onClick: (e) => { e.stopPropagation(); closeMenu(true); it.onClick(); },
        }, it.icon ? (typeof it.icon === 'string' ? icon(it.icon, 15) : it.icon) : null, h('span', null, it.label),
        radio ? h('span', { class: 'menu-check' }, it.checked ? icon('check', 14) : null) : null,
        it.disabled && it.title ? h('span', { class: 'menu-why' }, it.title) : null);
        buttons.push(b);
        return b;
      }));
    document.body.append(el);
    const r = btn.getBoundingClientRect();
    const mw = el.offsetWidth;
    const mh = el.offsetHeight;
    const aside = btn.closest('aside');
    // beside the button, outside its sidebar, bottom edges lined up (below it when the sidebar is a top bar)
    if (side === 'right' && (!aside || aside.offsetHeight > aside.offsetWidth)) {
      const edge = aside?.getBoundingClientRect().right ?? r.right;
      el.style.left = Math.min(innerWidth - mw - 8, edge + 8) + 'px';
      el.style.top = Math.max(8, Math.min(r.bottom - mh, innerHeight - mh - 8)) + 'px';
    } else {
      const below = r.bottom + 6 + mh < innerHeight;
      el.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.right - mw)) + 'px';
      el.style.top = (below ? r.bottom + 6 : Math.max(8, r.top - mh - 6)) + 'px';
    }
    btn.setAttribute('aria-expanded', 'true');
    const enabled = buttons.filter((b) => !b.disabled);
    const move = (d) => {
      const i = enabled.indexOf(document.activeElement);
      enabled[(i + d + enabled.length) % enabled.length]?.focus();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Home') { e.preventDefault(); enabled[0]?.focus(); }
      else if (e.key === 'End') { e.preventDefault(); enabled[enabled.length - 1]?.focus(); }
      else if (e.key === 'Tab') closeMenu();
    };
    const onDown = (e) => { if (!el.contains(e.target) && e.target !== btn && !btn.contains(e.target)) closeMenu(); };
    const onScroll = (e) => { if (!el.contains(e.target)) closeMenu(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    openMenu = { el, btn, off: () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    } };
    (enabled.find((b) => b.getAttribute('aria-checked') === 'true') || enabled[0])?.focus();
  }
  return btn;
}

/**
 * columns: [{ key, label, value(row), render(row), searchText(row), align, mono, strong }]
 * rowActions(row) -> [{ label, icon, onClick, danger, hidden, disabled, title, primary, separator }]
 *   primary actions show as icons; the rest go in the three-dot menu.
 * bulkActions: [{ label, icon, onClick(rows), danger, enabled(rows) }]
 * Selection survives searching, sorting and paging. Shift-click selects a range.
 */
export function dataTable(opts) {
  const {
    columns, rows, rowActions, bulkActions = [], searchPlaceholder = 'Search',
    emptyTitle = 'Nothing here yet', emptyText = '', initialSort, onRowOpen, toolbar = [], noun = 'row', rowLabel,
  } = opts;
  // Search, sort and page survive the list being rebuilt after an edit or delete.
  const saved = tableState.get(noun);
  let query = saved?.query ?? '';
  let sortKey = saved?.sortKey ?? initialSort?.key ?? columns[0].key;
  let sortDir = saved?.sortDir ?? initialSort?.dir ?? 'asc';
  let page = saved?.page ?? 0;
  let pageSize = Number(localStorage.getItem('billdesk-page-size')) || 10;
  let lastClicked = null;
  const selected = new Set();
  const colValue = (c, r) => (c.value ? c.value(r) : r[c.key]);
  const plural = (n) => `${n} ${n === 1 ? noun : (/[^aeiou]y$/.test(noun) ? noun.slice(0, -1) + 'ies' : noun + 's')}`;

  const search = h('input', {
    type: 'search', class: 'input', placeholder: searchPlaceholder, 'aria-label': searchPlaceholder, value: saved?.text ?? '',
    onInput: (e) => {
      query = e.target.value.trim().toLowerCase(); page = 0;
      // Never act on rows the search hides.
      const vis = new Set(filtered().map((x) => x.id));
      for (const id of [...selected]) if (!vis.has(id)) selected.delete(id);
      render();
    },
  });
  const headCheck = h('input', { type: 'checkbox', 'aria-label': 'Select all rows on this page', dataset: { fk: 'head' } });
  const thead = h('thead');
  const tbody = h('tbody');
  const selNote = h('div', { class: 'sel-note', hidden: true });
  const pager = h('div', { class: 'pager' });
  const bulkBar = h('div', { class: 'bulk-bar', role: 'toolbar', 'aria-label': 'Actions for selected rows', hidden: true });
  const tableEl = h('table', { class: 'dtable' }, thead, tbody);
  const tableWrap = h('div', { class: 'data-table' }, tableEl);
  // The table never scrolls sideways: when the rows are too wide for the
  // space, it steps down (tighter cells, then fewer columns, then shorter text).
  function fit() {
    if (!tableWrap.isConnected) return false;
    tableEl.classList.remove(...FIT);
    for (const c of FIT) {
      if (tableWrap.scrollWidth <= tableWrap.clientWidth + 1) break;
      tableEl.classList.add(c);
    }
    return true;
  }
  fitters.add(fit);
  // Also re-fit when the space changes without a window resize (sidebar, panes).
  if (window.ResizeObserver) {
    let lastW = 0;
    new ResizeObserver(() => { const w = tableWrap.clientWidth; if (w && w !== lastW) { lastW = w; requestAnimationFrame(fit); } }).observe(tableWrap);
  }
  const root = h('div', { class: 'table-block' },
    h('div', { class: 'toolbar' }, h('div', { class: 'search-box' }, icon('search', 15), search), h('span', { class: 'grow' }), toolbar),
    selNote,
    tableWrap,
    pager,
    bulkBar);
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected.size) { selected.clear(); render(); } });

  function filtered() {
    let list = rows;
    if (query) {
      list = list.filter((r) => columns.some((c) => {
        const v = c.searchText ? c.searchText(r) : colValue(c, r);
        return v !== null && v !== undefined && String(v).toLowerCase().includes(query);
      }));
    }
    const col = columns.find((c) => c.key === sortKey);
    if (col) list = [...list].sort((a, b) => cmp(colValue(col, a), colValue(col, b)) * (sortDir === 'asc' ? 1 : -1));
    return list;
  }

  function renderHead(shown) {
    clear(thead);
    const n = shown.filter((r) => selected.has(r.id)).length;
    headCheck.checked = shown.length > 0 && n === shown.length;
    headCheck.indeterminate = n > 0 && n < shown.length;
    headCheck.onchange = () => {
      const on = headCheck.checked;
      for (const r of shown) on ? selected.add(r.id) : selected.delete(r.id);
      render();
    };
    thead.append(h('tr', null,
      h('th', { class: 'col-check' }, h('label', { class: 'checkbox' }, headCheck)),
      columns.map((c) => {
        const active = c.key === sortKey;
        return h('th', {
          class: (c.align === 'right' ? 'num ' : '') + (c.optional ? (c.optional === 'narrow' ? 'opt-sm ' : 'opt ') : '') + (active ? 'sorted' : ''),
          'aria-sort': active ? (sortDir === 'asc' ? 'ascending' : 'descending') : null,
        }, h('button', {
          type: 'button', class: 'th-sort', dataset: { fk: 'sort:' + c.key },
          onClick: () => {
            if (sortKey === c.key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
            else { sortKey = c.key; sortDir = 'asc'; }
            render();
          },
        }, c.label, chevron()));
      }),
      rowActions ? h('th', { class: 'col-actions' }, 'Actions') : null));
  }

  function renderSelection(list, shown) {
    // "All on this page selected. Select all N" (Gmail style).
    clear(selNote);
    const pageAll = shown.length > 0 && shown.every((r) => selected.has(r.id));
    const allAll = list.length > 0 && list.every((r) => selected.has(r.id));
    selNote.hidden = !(pageAll && list.length > shown.length);
    if (!selNote.hidden) {
      add(selNote, allAll
        ? [`All ${plural(list.length)}${query ? ' matching this search' : ''} are selected. `,
          h('button', { type: 'button', class: 'link-btn', dataset: { fk: 'sel-all' }, onClick: () => { selected.clear(); render(); } }, 'Clear selection')]
        : [`All ${plural(shown.length)} on this page are selected. `,
          h('button', { type: 'button', class: 'link-btn', dataset: { fk: 'sel-all' }, onClick: () => { list.forEach((r) => selected.add(r.id)); render(); } },
            `Select all ${plural(list.length)}${query ? ' matching this search' : ''}`)]);
    }

    clear(bulkBar);
    // In the table's current order (so PDFs and CSVs follow the sort).
    const sel = [...list.filter((r) => selected.has(r.id)), ...rows.filter((r) => selected.has(r.id) && !list.includes(r))];
    bulkBar.hidden = sel.length === 0;
    if (!sel.length) return;
    add(bulkBar,
      h('span', { class: 'bulk-count' }, h('b', null, sel.length), ' selected'),
      h('span', { class: 'bulk-sep', 'aria-hidden': 'true' }),
      bulkActions.map((a) => h('button', {
        type: 'button', class: 'bulk-btn' + (a.danger ? ' danger' : ''),
        // Explains only when the action does not apply to this selection.
        title: a.why && a.enabled && !a.enabled(sel) ? a.why : null,
        onClick: async () => { await a.onClick(sel); },
      }, a.icon ? icon(a.icon, 15) : null, a.label)),
      h('span', { class: 'bulk-sep', 'aria-hidden': 'true' }),
      h('button', { type: 'button', class: 'bulk-btn bulk-x', dataset: { fk: 'sel-all' }, 'aria-label': 'Clear selection', title: 'Clear selection (Esc)', onClick: () => { selected.clear(); render(); } }, icon('x', 15)));
  }

  function renderPager(list) {
    clear(pager);
    const pages = Math.max(1, Math.ceil(list.length / pageSize));
    const from = list.length ? page * pageSize + 1 : 0;
    const to = Math.min(list.length, (page + 1) * pageSize);
    const go = (p) => { page = Math.min(Math.max(0, p), pages - 1); render(); };
    const nav = (name, label, p, off) => h('button', {
      type: 'button', class: 'btn icon-act', 'aria-label': label, title: label, disabled: off, dataset: { fk: 'pg:' + name }, onClick: () => go(p),
    }, icon(name));
    // Page numbers: first, last, and two around the current one.
    const nums = [];
    for (let i = 0; i < pages; i++) {
      if (i === 0 || i === pages - 1 || Math.abs(i - page) <= 1) nums.push(i);
      else if (nums[nums.length - 1] !== '...') nums.push('...');
    }
    add(pager,
      h('div', { class: 'pager-info' },
        list.length ? `${from}-${to} of ${list.length}` : '0 results',
        query && list.length !== rows.length ? h('span', { class: 'muted' }, ` (filtered from ${rows.length})`) : null),
      h('span', { class: 'grow' }),
      h('label', { class: 'pager-size' }, 'Rows per page',
        h('select', {
          class: 'input', 'aria-label': 'Rows per page', dataset: { fk: 'size' },
          onChange: (e) => { pageSize = Number(e.target.value); localStorage.setItem('billdesk-page-size', pageSize); page = 0; render(); },
        }, [10, 25, 50, 100].map((n) => h('option', { value: n, selected: n === pageSize }, n)))),
      h('div', { class: 'pager-nav' },
        nav('first', 'First page', 0, page === 0),
        nav('prev', 'Previous page', page - 1, page === 0),
        nums.map((n) => (n === '...'
          ? h('span', { class: 'pager-gap' }, '...')
          : h('button', { type: 'button', class: 'btn pager-num' + (n === page ? ' active' : ''), 'aria-label': `Page ${n + 1}`, 'aria-current': n === page ? 'page' : null, dataset: { fk: 'pn:' + n }, onClick: () => go(n) }, n + 1))),
        nav('next', 'Next page', page + 1, page >= pages - 1),
        nav('last', 'Last page', pages - 1, page >= pages - 1)));
  }

  // Re-rendering replaces the controls; put keyboard focus back on the same one.
  function render() {
    const fk = document.activeElement && root.contains(document.activeElement) ? document.activeElement.closest('[data-fk]')?.dataset.fk : null;
    draw();
    if (!fit()) setTimeout(fit, 0);
    tableState.set(noun, { query, sortKey, sortDir, page, text: search.value });
    if (fk) {
      const el = root.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
      (el && !el.disabled ? el
        : (fk.startsWith('pg:') ? root.querySelector('.pager-num.active')
          : fk === 'sel-all' ? root.querySelector('thead input[type=checkbox]') : null) || search).focus();
    }
  }
  function draw() {
    for (const id of [...selected]) if (!rows.some((r) => r.id === id)) selected.delete(id);
    const list = filtered();
    const pages = Math.max(1, Math.ceil(list.length / pageSize));
    if (page > pages - 1) page = pages - 1;
    const shown = list.slice(page * pageSize, (page + 1) * pageSize);
    renderHead(shown);
    renderSelection(list, shown);
    renderPager(list);
    clear(tbody);
    // Every table keeps the same height whatever the page size: a window of
    // VISIBLE_ROWS rows (padded with blank rows when there are fewer); a longer
    // page scrolls inside it under a fixed header.
    const span = columns.length + (rowActions ? 2 : 1);
    tableWrap.scrollTop = 0;
    if (!shown.length) {
      tbody.append(h('tr', { class: 'empty-row' }, h('td', { colspan: span },
        rows.length
          ? h('div', { class: 'empty-state' }, h('h3', null, 'No match'), h('p', null, 'Nothing matches this search.'))
          : h('div', { class: 'empty-state' }, h('h3', null, emptyTitle), emptyText ? h('p', null, emptyText) : null,
            toolbar.length ? h('div', { class: 'empty-acts' }, toolbar.map((el) => {
              const c = el.cloneNode(true);
              if (c.tagName === 'BUTTON') c.addEventListener('click', () => el.click());
              return c;
            })) : null))));
      return;
    }
    const cls = (c) => [c.align === 'right' ? 'num' : '', c.mono ? 'mono' : '', c.strong ? 'strong' : '', c.nowrap ? 'nowrap' : '', c.optional ? (c.optional === 'narrow' ? 'opt-sm' : 'opt') : '',
      // plain text (names) may be shortened to fit; numbers, IDs and badges never are
      !c.render && c.align !== 'right' && !c.nowrap && !c.mono ? 'txt' : ''].join(' ').trim() || null;
    shown.forEach((r) => {
      const acts = rowActions ? rowActions(r).filter((a) => !a.hidden) : [];
      const tr = h('tr', { 'aria-selected': selected.has(r.id) ? 'true' : null },
        h('td', { class: 'col-check' }, checkbox({
          checked: selected.has(r.id), 'aria-label': 'Select ' + (rowLabel ? rowLabel(r) : 'row'), dataset: { fk: 'sel:' + r.id },
          onClick: (e) => {
            const on = e.target.checked;
            const idx = list.indexOf(r);
            if (e.shiftKey && lastClicked !== null) {
              const a = list.indexOf(lastClicked);
              if (a >= 0) for (const x of list.slice(Math.min(a, idx), Math.max(a, idx) + 1)) on ? selected.add(x.id) : selected.delete(x.id);
            }
            on ? selected.add(r.id) : selected.delete(r.id);
            lastClicked = r;
            render();
          },
        })),
        columns.map((c) => {
          const v = c.render ? c.render(r) : (colValue(c, r) ?? '');
          // Long text is cut with "..." so rows keep one height; the full text is in the tooltip.
          return h('td', { class: cls(c), title: typeof v === 'string' && v.length > 10 ? v : null }, v === '' || v === null || v === undefined ? h('span', { class: 'muted', 'aria-label': 'None' }, '—') : v);
        }),
        rowActions ? h('td', { class: 'col-actions' }, h('div', { class: 'row-acts' },
          acts.filter((a) => a.primary).map((a) => iconButton({ ...a, label: rowLabel ? `${a.label}: ${rowLabel(r)}` : a.label, onClick: () => a.onClick(r) })),
          menuButton(acts.filter((a) => !a.primary).map((a) => ({ ...a, onClick: () => a.onClick(r) })), rowLabel ? `More actions for ${rowLabel(r)}` : 'More actions for this row'))) : null);
      if (onRowOpen) tr.addEventListener('dblclick', (e) => { if (!e.target.closest('button, input, a, label')) onRowOpen(r); });
      tbody.append(tr);
    });
    for (let k = shown.length; k < Math.min(pageSize, VISIBLE_ROWS); k++) tbody.append(h('tr', { class: 'pad-row', 'aria-hidden': 'true' }, h('td', { colspan: span })));
  }

  render();
  // Rebuilt after an action (not a page change): keep keyboard users in the table.
  if (saved) setTimeout(() => { if (root.isConnected && Date.now() - navAt > 400 && (!document.activeElement || document.activeElement === document.body || document.activeElement.id === 'main')) search.focus({ preventScroll: true }); }, 0);
  return root;
}
const tableState = new Map();
const VISIBLE_ROWS = 10; // keep in step with --visible-rows in app.css
// Order matters: the narrow-only column (Date) is the very last thing to go.
// Names get shorter before amount columns go; on very narrow screens the
// Actions column stops floating over the amounts and the table scrolls instead.
const FIT = ['fit-1', 'fit-3', 'fit-5', 'fit-2', 'fit-4', 'fit-6'];
const fitters = new Set();
let fitTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => { for (const f of fitters) if (!f()) fitters.delete(f); }, 80);
});
// The router marks page changes, so a freshly opened page keeps focus on its heading area.
let navAt = 0;
export const markNavigation = () => { navAt = Date.now(); };

// ---------- Dialogs (Graphite .mdl) ----------

function dialogShell(title, sub, body, footer, size = '') {
  const dlg = h('dialog', { class: ('mdl ' + size).trim(), 'aria-label': title },
    h('form', { method: 'dialog', class: 'mdl-in', novalidate: true },
      h('header', { class: 'mdl-h' }, h('div', null, h('h2', null, title), sub ? h('p', { class: 'mdl-sub' }, sub) : null),
        h('button', { type: 'button', class: 'btn icon-act mdl-x', 'aria-label': 'Close', title: 'Close', onClick: (e) => e.target.closest('dialog').close() }, icon('x'))),
      h('div', { class: 'mdl-b' }, body),
      h('footer', { class: 'mdl-f' }, h('span', { class: 'grow' }), footer)));
  document.body.append(dlg);
  // Focus goes back where it was; if that control is gone, to the page.
  const opener = document.activeElement;
  dlg.addEventListener('close', () => setTimeout(() => {
    dlg.remove();
    if (document.activeElement && document.activeElement !== document.body) return;
    if (opener?.isConnected && !opener.disabled) opener.focus();
    else document.getElementById('main')?.focus({ preventScroll: true });
  }, 0));
  return dlg;
}

/**
 * fields: [{ name, label, type, options:[[value,label]], required, placeholder,
 *            help, maxlength, list, upper, span, min, max, step }]
 * validate(values) -> { name: message }
 * onChange(name, values, set) lets one field fill another.
 * enhance({ inputs, get, set, dialog }) runs before the dialog opens (extra widgets).
 */
export function formDialog({ title, sub, fields, values = {}, submitLabel = 'Save', validate, onChange, enhance }) {
  return new Promise((resolve) => {
    const inputs = {};
    const errs = {};
    const get = () => Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()]));
    const set = (k, v) => { if (inputs[k]) { inputs[k].value = v; inputs[k].dispatchEvent(new Event('change')); } };
    const grid = h('div', { class: 'form-grid' }, fields.map((f) => {
      const id = 'f-' + f.name + '-' + Math.random().toString(36).slice(2, 7);
      let input;
      if (f.type === 'select') {
        input = h('select', { id, name: f.name, class: 'input' },
          (f.options || []).map(([v, l]) => h('option', { value: v, selected: String(values[f.name] ?? '') === String(v) }, l)));
      } else if (f.type === 'textarea') {
        input = h('textarea', { id, name: f.name, class: 'input', rows: 3, placeholder: f.placeholder || '', maxlength: f.maxlength }, values[f.name] ?? '');
      } else {
        input = h('input', {
          id, name: f.name, class: 'input', type: f.type || 'text', value: values[f.name] ?? '',
          placeholder: f.placeholder || '', maxlength: f.maxlength, inputmode: f.inputmode, autocomplete: 'off',
          list: f.list ? id + '-list' : null, min: f.min, max: f.max, step: f.step,
        });
      }
      if (f.upper) input.addEventListener('input', () => { const p = input.selectionStart; input.value = input.value.toUpperCase(); input.setSelectionRange?.(p, p); });
      input.addEventListener('input', () => onChange && onChange(f.name, get(), set));
      input.addEventListener('change', () => onChange && onChange(f.name, get(), set));
      inputs[f.name] = input;
      errs[f.name] = h('div', { class: 'field-error', id: id + '-err', 'aria-live': 'polite' });
      input.setAttribute('aria-describedby', id + '-err');
      input.addEventListener('input', () => { errs[f.name].textContent = ''; input.removeAttribute('aria-invalid'); });
      return h('div', { class: 'field' + (f.span ? ' full' : '') },
        h('label', { for: id }, f.label, f.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
        input,
        f.list ? h('datalist', { id: id + '-list' }, f.list.map((o) => (Array.isArray(o) ? h('option', { value: o[0] }, o[1]) : h('option', { value: o })))) : null,
        f.help ? h('div', { class: 'hint' }, f.help) : null,
        errs[f.name]);
    }));

    const save = h('button', { type: 'submit', class: 'btn primary', value: 'save' }, submitLabel);
    const cancel = h('button', { type: 'button', class: 'btn', onClick: () => dlg.close() }, 'Cancel');
    const dlg = dialogShell(title, sub, grid, [cancel, save]);
    let result = null;

    dlg.querySelector('form').addEventListener('submit', (e) => {
      const v = get();
      const problems = {};
      for (const f of fields) if (f.required && !v[f.name]) problems[f.name] = `${f.label} is required.`;
      const more = validate ? validate(v) || {} : {};
      for (const [k, m] of Object.entries(more)) if (m && !problems[k]) problems[k] = m;
      for (const k of Object.keys(errs)) errs[k].textContent = problems[k] || '';
      for (const [k, el] of Object.entries(inputs)) {
        if (problems[k]) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
      }
      if (Object.values(problems).some(Boolean)) {
        e.preventDefault();
        inputs[fields.find((f) => problems[f.name]).name].focus();
        return;
      }
      result = v;
    });
    dlg.addEventListener('close', () => resolve(result));
    if (enhance) enhance({ inputs, get, set, dialog: dlg });
    dlg.showModal();
    const first = fields.find((f) => !values[f.name]) || fields[0];
    inputs[first.name].focus();
  });
}

export function confirmDialog(message, { title = 'Please confirm', okLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    let ok = false;
    const okBtn = h('button', { type: 'submit', class: 'btn ' + (danger ? 'danger' : 'primary'), onClick: () => { ok = true; } }, okLabel);
    const dlg = dialogShell(title, null, h('p', { class: 'mdl-what' }, message),
      [h('button', { type: 'button', class: 'btn', onClick: () => dlg.close() }, cancelLabel), okBtn], 'small');
    dlg.addEventListener('close', () => resolve(ok));
    dlg.showModal();
    // Enter on its own never goes ahead: the safe button has focus.
    dlg.querySelector('.mdl-f .btn:not(.danger):not(.primary)').focus();
  });
}

// ---------- Toasts (Graphite .toaster) ----------

let toaster = null;
export function toast(message, kind = 'ok') {
  if (!toaster) {
    toaster = h('div', { class: 'toaster', role: 'status', 'aria-live': 'polite' });
    document.body.append(toaster);
  }
  const cls = kind === 'error' ? 'danger' : kind === 'info' ? '' : 'ok';
  const t = h('div', { class: ('toast-item ' + cls).trim() },
    h('div', { class: 'toast-msg' }, message),
    h('button', { type: 'button', class: 'toast-x', 'aria-label': 'Dismiss', onClick: () => hide() }, '×'));
  toaster.append(t);
  requestAnimationFrame(() => t.classList.add('in'));
  const hide = () => { clearTimeout(timer); t.classList.add('out'); setTimeout(() => t.remove(), 220); };
  // Long enough to read (60ms a character, at least 5s; errors 8s), and paused
  // while the pointer or keyboard focus is on it.
  const ms = Math.max(kind === 'error' ? 8000 : 5000, String(message).length * 60);
  let timer = setTimeout(hide, ms);
  const pause = () => clearTimeout(timer);
  const resume = () => { clearTimeout(timer); if (!t.matches(':hover') && !t.contains(document.activeElement)) timer = setTimeout(hide, 2500); };
  t.addEventListener('pointerenter', pause);
  t.addEventListener('focusin', pause);
  t.addEventListener('pointerleave', resume);
  t.addEventListener('focusout', () => setTimeout(resume, 0));
}

export function downloadBlob(blob, filename) {
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function toCSV(headers, rows) {
  const esc = (v) => {
    let s = String(v ?? '');
    // Stop spreadsheet formula injection, but leave phone numbers (+91 ...) and
    // negative amounts as they are.
    if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s().,-]+$/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [headers, ...rows].map((r) => r.map(esc).join(',')).join('\n');
}

// ---------- loading animation ----------
// The FairBill mark in a circle: the bill paper slides down into view, then
// the tick is drawn. Same drawing as logo.svg (and the boot copy in index.html).
const LOADER_SVG = '<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">'
  + '<path class="fbl-paper" d="M20 12h24a3 3 0 0 1 3 3v36l-4.5-3-4.5 3-4.5-3-4.5 3-4.5-3-4.5 3-4.5-3V15a3 3 0 0 1 3-3z"/>'
  + '<path class="fbl-tick" pathLength="1" d="M24.5 31.5l5.5 5.5 10-11"/></svg>';

// size: 'lg' (page), 'md' (a panel) or 'sm' (inline, label beside it).
// quiet: the label is for screen readers only (just the animation shows).
export function loader({ size = 'md', label = 'Loading...', quiet = false } = {}) {
  const mark = h('span', { class: 'fbl-mark' });
  mark.innerHTML = LOADER_SVG; // a fixed string from this file, never user data
  return h('span', { class: `fb-loader ${size}`, role: 'status' }, mark,
    h('span', { class: quiet ? 'sr-only' : 'fbl-label' }, label));
}

// Runs work(); if it takes longer than `delay`, covers the visible part of
// `el` (or the whole window) with the loader, and keeps it up for at least
// `min` ms so it never just flashes. The page underneath is left alone.
export async function whileLoading(work, { el = null, label = 'Loading...', quiet = false, delay = 150, min = 600 } = {}) {
  let cover = null;
  let shownAt = 0;
  const timer = setTimeout(() => {
    cover = h('div', { class: 'fbl-cover' + (el ? '' : ' full') }, loader({ size: 'lg', label, quiet }));
    if (el) {
      const r = el.getBoundingClientRect();
      const top = Math.max(r.top, 0);
      Object.assign(cover.style, { left: r.left + 'px', top: top + 'px', width: r.width + 'px', height: Math.max(0, Math.min(r.bottom, innerHeight) - top) + 'px' });
    }
    document.body.append(cover);
    shownAt = Date.now();
  }, delay);
  try {
    return await work();
  } finally {
    clearTimeout(timer);
    if (cover) {
      const left = min - (Date.now() - shownAt);
      if (left > 0) await new Promise((ok) => setTimeout(ok, left));
      cover.remove();
    }
  }
}
