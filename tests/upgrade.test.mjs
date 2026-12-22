// Moving a version 1 database (one company) to version 2 (many companies).
import test from 'node:test';
import assert from 'node:assert/strict';
import { upgradeSnapshot } from '../web/js/db.js';

test('the single company becomes a company row and keeps its invoice counters', () => {
  const out = upgradeSnapshot({
    meta: [
      { key: 'company', value: { name: 'Sri Lakshmi Traders', prefix: 'INV' } },
      { key: 'counter:26-27', value: 4 },
      { key: 'counter:draft', value: 7 },
      { key: 'backup:last', value: { at: 1 } },
    ],
    bills: [{ id: 'a', status: 'final' }, { id: 'b', status: 'draft', companyId: 'keep' }],
  });
  assert.equal(out.companies.length, 1);
  const id = out.companies[0].id;
  assert.equal(out.companies[0].name, 'Sri Lakshmi Traders');
  assert.deepEqual(out.meta.map((m) => m.key).sort(), ['backup:last', `counter:${id}:26-27`, 'counter:draft'].sort());
  assert.equal(out.meta.find((m) => m.key === `counter:${id}:26-27`).value, 4);
  assert.equal(out.bills[0].companyId, id);
  assert.equal(out.bills[1].companyId, 'keep');
});

test('a version 2 snapshot is left as it is', () => {
  const data = { meta: [{ key: 'counter:x:26-27', value: 2 }], bills: [], companies: [{ id: 'x', name: 'A' }] };
  const out = upgradeSnapshot(structuredClone(data));
  assert.deepEqual(out, data);
});
