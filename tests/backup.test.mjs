import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSnapshot } from '../web/js/db.js';

const good = () => ({ app: 'billdesk', version: 2, data: {
  meta: [{ key: 'counter:draft', value: 3 }], items: [{ id: 'i1', name: 'Chair' }], customers: [],
  bills: [{ id: 'b1', status: 'draft', companyId: 'c1', draftNo: 'DRAFT-0001', date: '2026-12-21', lines: [{ name: 'Chair' }] },
    { id: 'b2', status: 'final', companyId: 'c1', number: 'A/26-27/0001', date: '2026-12-21', company: { name: 'A' }, lines: [] }], companies: [{ id: 'c1', name: 'A' }] } });

test('a complete backup passes and gives counts', () => {
  assert.deepEqual(checkSnapshot(good()), { meta: 1, items: 1, customers: 0, bills: 2, companies: 1 });
});

test('wrong shapes are refused before anything changes', () => {
  const cases = [
    null, {}, { app: 'other', data: {} }, { app: 'billdesk' },
    { app: 'billdesk', data: { items: [{ name: 'x' }] } },                 // no meta/bills, row without id
    { app: 'billdesk', data: { bills: 'oops', items: 5 } },
    { ...good(), data: { ...good().data, items: [{ name: 'no id' }] } },
    { ...good(), data: { ...good().data, bills: [{ id: 'b1' }, { id: 'b1' }] } }, // duplicate key
    { ...good(), data: { ...good().data, meta: [{ value: 1 }] } },
    { ...good(), data: { ...good().data, customers: [null] } },
    { ...good(), version: 99 },
    { ...good(), version: 'zzz' },
    { ...good(), data: { ...good().data, bills: [{ id: 'b1', status: 'final', lines: 'oops', companyId: 7, number: 12 }] } },
    { ...good(), data: { ...good().data, bills: [{ id: 'b1', status: 'paid', lines: [] }] } },
    { ...good(), data: { ...good().data, bills: [{ id: 'b1', status: 'final', number: 'X/1', date: '2026-01-01', lines: [] }] } }, // no frozen company
    { ...good(), data: { ...good().data, bills: [{ id: 'b1', status: 'draft', companyId: 'gone', lines: [] }] } },
    { ...good(), data: { ...good().data, companies: [{ id: 'c1', name: 42 }] } },
  ];
  for (const c of cases) assert.throws(() => checkSnapshot(c), JSON.stringify(c)?.slice(0, 60));
});
