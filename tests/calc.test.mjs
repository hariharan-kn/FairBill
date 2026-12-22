import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBill, allocate, money, amountInWords, fiscalYear, billNumber, parseScaled } from '../web/js/calc.js';
import { checkGSTIN, checkCode } from '../web/js/gst.js';

test('bill discount reduces taxable value before GST', () => {
  const r = computeBill({
    lines: [{ qty: '1', rate: '10000', discPct: '0', gstRate: '18' }],
    billDiscount: '1000',
    interState: false,
  });
  assert.equal(r.ok, true);
  assert.equal(money(r.totals.taxable), '9,000.00');
  assert.equal(money(r.totals.cgst), '810.00');
  assert.equal(money(r.totals.sgst), '810.00');
  assert.equal(money(r.totals.total), '10,620.00');
});

test('inter-state uses IGST only', () => {
  const r = computeBill({ lines: [{ qty: '2', rate: '500', gstRate: '12' }], interState: true });
  assert.equal(r.totals.cgst, 0n);
  assert.equal(money(r.totals.igst), '120.00');
  assert.equal(money(r.totals.total), '1,120.00');
});

test('line discount then bill discount shared by value, mixed rates', () => {
  const r = computeBill({
    lines: [
      { qty: '3', rate: '100', discPct: '10', gstRate: '5' },   // 300 - 30 = 270
      { qty: '1.5', rate: '200', discPct: '0', gstRate: '18' }, // 300
    ],
    billDiscount: '57',
    interState: false,
  });
  // 57 shared 270:300 -> 27 and 30
  assert.equal(money(r.lines[0].taxable), '243.00');
  assert.equal(money(r.lines[1].taxable), '270.00');
  assert.equal(money(r.lines[0].cgst), '6.08'); // 243 * 2.5% = 6.075 -> 6.08
  assert.equal(r.taxSummary.length, 2);
  const exact = r.totals.taxable + r.totals.tax;
  assert.equal(r.totals.exact, exact);
  assert.equal(r.totals.total % 100n, 0n);
  assert.equal(r.totals.total - r.totals.exact, r.totals.roundOff);
});

test('reverse charge shows tax but leaves it out of the total', () => {
  const r = computeBill({ lines: [{ qty: '1', rate: '1000', gstRate: '18' }], reverseCharge: true });
  assert.equal(money(r.totals.tax), '180.00');
  assert.equal(money(r.totals.reverseChargeTax), '180.00');
  assert.equal(money(r.totals.total), '1,000.00');
});

test('sample bill: 2075.5 kg at 245, 5% intra-state', () => {
  const r = computeBill({ lines: [{ qty: '2075.5', rate: '245', gstRate: '5' }] });
  assert.equal(money(r.totals.taxable), '5,08,497.50');
  assert.equal(money(r.totals.cgst), '12,712.44');
  assert.equal(money(r.totals.total), '5,33,922.00');
});

test('allocate always sums exactly', () => {
  const parts = allocate(100n, [1n, 1n, 1n]);
  assert.deepEqual(parts, [34n, 33n, 33n]);
  assert.equal(allocate(0n, [5n]).length, 1);
});

test('bad input is reported, not guessed', () => {
  const r = computeBill({ lines: [{ qty: 'abc', rate: '1.234', gstRate: '18' }], billDiscount: '99' });
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 3);
});

test('decimal parsing', () => {
  assert.equal(parseScaled('1,234.5', 2), 123450n);
  assert.equal(parseScaled('.5', 3), 500n);
  assert.equal(parseScaled('1.2.3', 2), null);
  assert.equal(parseScaled('-1', 2), null);
});

test('words, fiscal year, numbers', () => {
  assert.equal(amountInWords(1062000n), 'Rupees Ten Thousand Six Hundred Twenty Only');
  assert.equal(amountInWords(1234567850n), 'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Fifty Paise Only');
  assert.equal(fiscalYear('2026-12-21'), '26-27');
  assert.equal(fiscalYear('2027-03-31'), '26-27');
  assert.equal(fiscalYear('2027-04-01'), '27-28');
  assert.equal(billNumber('INV', '26-27', 7), 'INV/26-27/0007');
  assert.throws(() => billNumber('TOOLONG', '26-27', 1));
});

test('GSTIN and HSN checks', () => {
  assert.equal(checkGSTIN('27AAPFU0939F1ZV'), '');
  assert.notEqual(checkGSTIN('27AAPFU0939F1ZX'), '');
  assert.notEqual(checkGSTIN('99AAPFU0939F1ZV'), '');
  assert.equal(checkCode('goods', '8471'), '');
  assert.notEqual(checkCode('goods', '847'), '');
  assert.equal(checkCode('service', '998314'), '');
  assert.notEqual(checkCode('service', '123456'), '');
});
