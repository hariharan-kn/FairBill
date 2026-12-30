// Type-ahead picker used inside the bill: pick an existing record or
// add a new one from a popup form without leaving the bill.

import { h, clear, loader } from './ui.js';

let seq = 0;

/**
 * opts: {
 *   value, placeholder, label,
 *   search(text) -> [{ label, sub, value }],
 *   onPick(value), onCreate(text) -> Promise, createLabel(text) -> string,
 *   onText(text)  (called as the user types)
 * }
 */
export function combo(opts) {
  const id = 'combo-' + (++seq);
  const list = h('ul', { class: 'combo-list', role: 'listbox', id: id + '-list', hidden: true });
  const input = h('input', {
    class: 'ink combo-input', value: opts.value || '', placeholder: opts.placeholder || '',
    role: 'combobox', 'aria-expanded': 'false', 'aria-controls': id + '-list', 'aria-autocomplete': 'list',
    'aria-label': opts.label, autocomplete: 'off', spellcheck: 'false',
  });
  let options = [];
  let active = -1;
  let searchSeq = 0;

  // The list floats above the page (position: fixed), so a table or a
  // scrolling box around the input never cuts it off.
  function place() {
    if (list.hidden) return;
    const r = input.getBoundingClientRect();
    list.style.position = 'fixed';
    list.style.minWidth = Math.max(r.width, 180) + 'px';
    list.style.left = Math.max(8, Math.min(r.left, innerWidth - list.offsetWidth - 8)) + 'px';
    const below = innerHeight - r.bottom;
    if (below < list.offsetHeight + 12 && r.top > below) list.style.top = Math.max(8, r.top - list.offsetHeight - 4) + 'px';
    else list.style.top = (r.bottom + 4) + 'px';
  }
  const onScroll = (e) => { if (!list.contains(e.target)) place(); };

  function close() {
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', place);
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }

  async function open() {
    const my = ++searchSeq;
    const text = input.value.trim();
    // A slow search (the HSN list loading for the first time) shows the loader.
    const slow = setTimeout(() => {
      if (my !== searchSeq || document.activeElement !== input) return;
      clear(list);
      list.append(h('li', { class: 'combo-loading', role: 'presentation' }, loader({ size: 'sm', label: 'Searching...' })));
      list.hidden = false;
      place();
    }, 150);
    const found = (await opts.search(text).finally(() => clearTimeout(slow))).slice(0, opts.max || 8);
    if (my !== searchSeq || document.activeElement !== input) return; // a newer search, or focus moved on
    options = found.map((f) => ({ kind: 'pick', ...f }));
    const exact = found.some((f) => f.label.trim().toLowerCase() === text.toLowerCase());
    if (opts.createLabel && !exact && (text || !found.length)) options.push({ kind: 'create', label: opts.createLabel(text) });
    if (!options.length) { close(); return; }
    clear(list);
    options.forEach((o, i) => {
      list.append(h('li', {
        id: `${id}-o${i}`, role: 'option', class: 'combo-opt' + (o.kind === 'create' ? ' create' : ''),
        'aria-selected': 'false',
        onMousedown: (e) => { e.preventDefault(); choose(i); },
      }, h('span', { class: o.mono ? 'mono' : null }, o.label), o.sub ? h('span', { class: 'combo-sub' }, o.sub) : null));
    });
    list.hidden = false;
    place();
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    input.setAttribute('aria-expanded', 'true');
    setActive(found.length && text ? 0 : -1);
  }

  function setActive(i) {
    active = i;
    [...list.children].forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
    if (i >= 0) {
      input.setAttribute('aria-activedescendant', `${id}-o${i}`);
      list.children[i].scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  async function choose(i) {
    const o = options[i];
    close();
    if (!o) return;
    if (o.kind === 'pick') {
      input.value = o.text ?? o.label;
      opts.onPick(o.value);
    } else {
      await opts.onCreate(input.value.trim());
    }
  }

  // Opens on click or typing, not on focus, so returning focus after a popup does not reopen it.
  input.addEventListener('click', () => { if (list.hidden) open(); });
  input.addEventListener('input', () => { opts.onText && opts.onText(input.value); open(); });
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', (e) => {
    if (list.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { open(); e.preventDefault(); return; }
    if (e.key === 'ArrowDown') { setActive(Math.min(active + 1, options.length - 1)); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { setActive(Math.max(active - 1, 0)); e.preventDefault(); }
    else if (e.key === 'Enter' && !list.hidden) {
      e.preventDefault();
      if (active < 0 && !opts.createLabel) { close(); return; }
      choose(active >= 0 ? active : options.length - 1);
    } else if (e.key === 'Escape') close();
  });

  const wrap = h('div', { class: 'combo' }, input, list);
  wrap.input = input;
  return wrap;
}
