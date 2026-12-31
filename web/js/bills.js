// Bills list.

import * as db from './db.js';
import { h, dataTable, confirmDialog, toast, downloadBlob, toCSV } from './ui.js';
import { icon } from './icons.js';
import { money } from './calc.js';
import { printBills, computeFor } from './billEditor.js';
import { stateName } from './gst.js';

const big = (s) => BigInt(s || '0');
// 320000n paise -> "3200.00" (no grouping, so spreadsheets read it as a number).
const plain = (p) => { const n = p < 0n ? -p : p; return (p < 0n ? '-' : '') + (n / 100n) + '.' + String(n % 100n).padStart(2, '0'); };
const fmtDate = (iso) => (iso ? iso.split('-').reverse().join('-') : '');
const STATUS = { draft: 'Draft', final: 'Invoice', cancelled: 'Cancelled' };
const BADGE = { draft: 'outline', final: 'ok', cancelled: 'danger' };

export async function billsPage(root) {
  const rows = await db.all('bills');
  // Drafts made before draft ids existed get one now.
  for (const b of rows) {
    if (b.status === 'draft' && !b.draftNo) { b.draftNo = await db.nextDraftNo(); await db.put('bills', b); }
  }
  const refresh = () => billsPage(root);
  // Invoices show the company as frozen on them; drafts show the live one.
  const coNames = new Map((await db.all('companies')).map((c) => [c.id, c.name]));
  const companiesById = new Map((await db.all('companies')).map((c) => [c.id, c]));
  const coOf = (b) => (b.status === 'draft' ? companiesById.get(b.companyId) : b.company) || null;
  // Drafts show the customer's current name; invoices keep the name they were made with.
  const custById = new Map((await db.all('customers')).map((c) => [c.id, c]));
  const custGstin = (b) => (b.status === 'draft' && custById.get(b.customer?.id) ? custById.get(b.customer.id).gstin : b.customer?.gstin) || '';
  const custName = (b) => (b.status === 'draft' && custById.get(b.customer?.id)?.name) || b.customer?.name || '';
  const coName = (b) => (b.status === 'draft' ? coNames.get(b.companyId) : b.company?.name) || '';
  const nameCount = new Map();
  for (const c of companiesById.values()) nameCount.set(c.name, (nameCount.get(c.name) || 0) + 1);
  const dupNames = new Set([...nameCount].filter(([, n]) => n > 1).map(([n]) => n));
  const open = (b) => { location.hash = '#/invoices/' + b.id; };
  const idOf = (b) => b.number || b.draftNo || '';

  const deleteDrafts = async (list) => {
    const drafts = list.filter((b) => b.status === 'draft');
    if (!drafts.length) { toast('Only drafts can be deleted. Invoices can be cancelled.', 'info'); return; }
    const skipped = list.length - drafts.length;
    const one = drafts.length === 1;
    const what = one ? `draft ${drafts[0].draftNo || ''}`.trim() : `${drafts.length} drafts`;
    if (!await confirmDialog(`Delete ${what}? This cannot be undone.${skipped ? ` ${skipped === 1 ? '1 invoice' : skipped + ' invoices'} will be kept: invoices can only be cancelled.` : ''}`, { title: one ? 'Delete draft' : 'Delete drafts', okLabel: one ? 'Delete draft' : 'Delete drafts', cancelLabel: 'Keep', danger: true })) return;
    // Checked again when deleting: a draft may have become an invoice in another tab.
    const n = await db.deleteDrafts(drafts.map((b) => b.id));
    const gone = drafts.length - n;
    const keptMsg = gone === 1 ? '1 draft became an invoice in another tab, so it was kept.' : `${gone} drafts became invoices in another tab, so they were kept.`;
    toast(!gone ? (n === 1 ? 'Draft deleted.' : `${n} drafts deleted.`)
      : n ? `${n === 1 ? '1 draft' : n + ' drafts'} deleted. ${keptMsg}` : `Nothing deleted. ${keptMsg}`, gone ? 'info' : undefined);
    refresh();
  };
  const cancelInvoice = async (b) => {
    if (!await confirmDialog(`Cancel invoice ${b.number}? It stays in the list marked Cancelled and its number is not reused.`, { title: 'Cancel invoice', okLabel: 'Cancel invoice', cancelLabel: 'Keep invoice', danger: true })) return;
    try {
      await db.cancelInvoice(b.id);
      toast(`Invoice ${b.number} cancelled.`);
    } catch (e) { toast(e.message, 'error'); }
    refresh();
  };
  const exportCSV = (list) => downloadBlob(new Blob([toCSV(
    ['Invoice No', 'Draft ID', 'Date', 'Status', 'Company', 'Company GSTIN', 'Customer', 'Customer GSTIN', 'Place of supply',
      'Reverse charge', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total tax', 'Round off', 'Invoice value'],
    list.map((b) => {
      const co = coOf(b);
      const t = computeFor(b, co).result.totals;
      return [b.number, b.draftNo, fmtDate(b.date), STATUS[b.status], co?.name || '', co?.gstin || '', custName(b), custGstin(b),
        b.placeOfSupply ? `${b.placeOfSupply}-${stateName(b.placeOfSupply)}` : '', b.reverseCharge ? 'Y' : 'N',
        plain(t.taxable), plain(t.cgst), plain(t.sgst), plain(t.igst), plain(t.tax), plain(t.roundOff || 0n), plain(t.total)];
    }),
  )], { type: 'text/csv' }), list.length === 1 ? `invoice-${(list[0].number || list[0].draftNo || 'invoice').replace(/\//g, '-')}.csv` : 'invoices.csv');
  const download = (list) => printBills(list.map((b) => b.id));

  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Invoices'), h('p', null, 'For businesses (B2B). Drafts get a draft ID; generating the invoice gives it the invoice number and freezes it.'))),
    dataTable({
      rows,
      noun: 'invoice',
      searchPlaceholder: 'Search invoices',
      emptyTitle: 'No invoices yet',
      emptyText: 'Click New invoice to make the first one.',
      initialSort: { key: 'date', dir: 'desc' },
      toolbar: [h('a', { class: 'btn primary', href: '#/invoices/new' }, icon('plus'), 'New invoice')],
      columns: [
        {
          key: 'id', label: 'Invoice no.', value: idOf, nowrap: true, searchText: (b) => `${b.number || ''} ${b.draftNo || ''}`,
          render: (b) => h('div', { class: 'id-cell' },
            b.number ? h('span', { class: 'mono strong' }, b.number) : h('span', { class: 'mono' }, b.draftNo || 'Draft'),
            b.number && b.draftNo ? h('span', { class: 'sub' }, 'from ' + b.draftNo) : null),
        },
        { key: 'date', label: 'Date', nowrap: true, optional: 'narrow', value: (b) => b.date + String(b.finalizedAt || b.createdAt || 0).padStart(15, '0'), searchText: (b) => fmtDate(b.date), render: (b) => fmtDate(b.date) },
        {
          key: 'company', label: 'Company', value: coName, searchText: (b) => `${coName(b)} ${coOf(b)?.gstin || ''}`,
          // Companies that share a name are told apart by their GSTIN.
          render: (b) => (dupNames.has(coName(b))
            ? h('div', { class: 'id-cell co-cell', title: `${coName(b)} - ${coOf(b)?.gstin || 'Unregistered'}` }, h('span', null, coName(b)), h('span', { class: 'sub mono' }, coOf(b)?.gstin || 'Unregistered'))
            : coName(b)),
        },
        { key: 'customer', label: 'Customer', value: custName },
        { key: 'status', label: 'Status', value: (b) => STATUS[b.status], render: (b) => h('span', { class: 'badge ' + BADGE[b.status] }, h('span', { class: 'dot' }), STATUS[b.status]) },
        { key: 'taxable', label: 'Taxable', align: 'right', optional: true, value: (b) => big(b.summary?.taxable), searchText: () => '', render: (b) => money(big(b.summary?.taxable)) },
        { key: 'tax', label: 'GST', align: 'right', optional: true, value: (b) => big(b.summary?.tax), searchText: () => '', render: (b) => money(big(b.summary?.tax)) },
        { key: 'total', label: 'Total', align: 'right', value: (b) => big(b.summary?.total), searchText: (b) => money(big(b.summary?.total)), render: (b) => h('span', { class: 'strong' }, money(big(b.summary?.total))) },
      ],
      onRowOpen: open,
      rowLabel: (b) => idOf(b) || 'invoice',
      // Only the actions that apply to this bill.
      rowActions: (b) => {
        const draft = b.status === 'draft';
        const final = b.status === 'final';
        return [
          draft ? { icon: 'edit', label: 'Edit draft', onClick: open, primary: true } : { icon: 'view', label: 'View invoice', onClick: open, primary: true },
          { icon: 'invoice', label: 'Generate invoice', hidden: !draft, onClick: () => { location.hash = '#/invoices/' + b.id + '?generate=1'; } },
          { icon: 'download', label: 'Download PDF', onClick: () => download([b]) },
          { icon: 'copy', label: 'Duplicate as new draft', onClick: () => { location.hash = '#/invoices/new?duplicate=' + b.id; } },
          { icon: 'sheet', label: 'Export CSV', onClick: () => exportCSV([b]) },
          { separator: true, hidden: !draft && !final },
          { icon: 'trash', label: 'Delete draft', danger: true, hidden: !draft, onClick: () => deleteDrafts([b]) },
          { icon: 'ban', label: 'Cancel invoice', danger: true, hidden: !final, onClick: () => cancelInvoice(b) },
        ];
      },
      bulkActions: [
        { icon: 'download', label: 'Download PDF', onClick: download },
        { icon: 'sheet', label: 'Export CSV', onClick: exportCSV },
        { icon: 'trash', label: 'Delete drafts', danger: true, enabled: (sel) => sel.some((b) => b.status === 'draft'), why: 'Only drafts can be deleted; invoices can only be cancelled.', onClick: deleteDrafts },
      ],
    }),
  );
}
