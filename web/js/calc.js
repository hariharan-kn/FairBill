// The bill engine. It owns every number on a bill: line amounts, discounts,
// taxable value, GST and the total. Screens only display what it returns.
//
// Money is held as BigInt paise, quantities as BigInt thousandths and
// percentages as BigInt hundredths, so there is no floating-point drift.
//
// GST rules followed:
// - Discount shown on the invoice reduces the taxable value (CGST Act s.15(3)(a)),
//   so line discounts and the bill discount both apply before tax.
// - The bill discount is shared across lines in proportion to their value.
// - Supply inside the company's state: CGST + SGST (half each).
//   Supply to another state: IGST.
// - The total is rounded to the nearest rupee and the difference shown as round off.
// - Reverse charge: tax is worked out and shown, but the buyer pays it, so it
//   is left out of the bill total.

const PAISE = 100n;

// parseScaled("12.345", 3) -> 12345n. Returns null for bad input.
export function parseScaled(text, places) {
  const s = String(text ?? '').trim().replace(/,/g, '');
  if (s === '') return 0n;
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[1] === '' && (m[2] ?? '') === '')) return null;
  const frac = (m[2] ?? '');
  if (frac.length > places) return null;
  return BigInt((m[1] || '0') + frac.padEnd(places, '0'));
}

// Half-up division for non-negative numbers.
function divRound(n, d) {
  return (2n * n + d) / (2n * d);
}

export function formatScaled(v, places) {
  const neg = v < 0n;
  let s = (neg ? -v : v).toString().padStart(places + 1, '0');
  const whole = s.slice(0, s.length - places);
  const frac = s.slice(s.length - places);
  return (neg ? '-' : '') + whole + (places ? '.' + frac : '');
}

// Paise -> "1,23,456.78" (Indian grouping).
export function money(p) {
  const neg = p < 0n;
  const abs = neg ? -p : p;
  const rupees = abs / PAISE;
  const paise = (abs % PAISE).toString().padStart(2, '0');
  let r = rupees.toString();
  if (r.length > 3) {
    const last3 = r.slice(-3);
    let rest = r.slice(0, -3);
    rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    r = rest + ',' + last3;
  }
  return (neg ? '-' : '') + r + '.' + paise;
}

// Shares `amount` across `weights` in proportion, summing exactly to amount.
// Leftover paise go to the lines with the largest remainders.
export function allocate(amount, weights) {
  const total = weights.reduce((a, b) => a + b, 0n);
  if (total === 0n || amount === 0n) return weights.map(() => 0n);
  const parts = weights.map((w) => (amount * w) / total);
  const rems = weights.map((w, i) => ({ i, r: (amount * w) % total }));
  let left = amount - parts.reduce((a, b) => a + b, 0n);
  rems.sort((a, b) => (b.r > a.r ? 1 : b.r < a.r ? -1 : a.i - b.i));
  for (let k = 0; left > 0n; k++, left--) parts[rems[k % rems.length].i] += 1n;
  return parts;
}

/**
 * Compute a bill.
 * @param {object} bill
 *   lines: [{ qty, rate, discPct, gstRate }]  (decimal strings / numbers)
 *   billDiscount: rupees as decimal string
 *   interState: boolean
 *   reverseCharge: boolean (the buyer pays the GST to the government, so it
 *                  is shown on the bill but not added to the total)
 * @returns {{ok:boolean, errors:string[], lines:object[], totals:object, taxSummary:object[]}}
 */
export function computeBill(bill) {
  const errors = [];
  const inLines = bill.lines || [];
  const work = inLines.map((l, idx) => {
    const n = idx + 1;
    const qty = parseScaled(l.qty, 3);
    const rate = parseScaled(l.rate, 2);
    const disc = parseScaled(l.discPct, 2);
    const gst = parseScaled(l.gstRate, 2);
    if (qty === null) errors.push(`Line ${n}: quantity is not a number (up to 3 decimals).`);
    if (rate === null) errors.push(`Line ${n}: rate is not a number (up to 2 decimals).`);
    if (disc === null || (disc !== null && disc > 10000n)) errors.push(`Line ${n}: discount % must be 0 to 100.`);
    if (gst === null || (gst !== null && gst > 10000n)) errors.push(`Line ${n}: GST % must be 0 to 100.`);
    const q = qty ?? 0n, r = rate ?? 0n, d = disc ?? 0n, g = gst ?? 0n;
    const gross = divRound(q * r, 1000n);
    const lineDisc = divRound(gross * d, 10000n);
    return { gross, lineDisc, afterLineDisc: gross - lineDisc, gstBp: g };
  });

  const subTotal = work.reduce((a, w) => a + w.afterLineDisc, 0n);
  let billDisc = parseScaled(bill.billDiscount, 2);
  if (billDisc === null) {
    errors.push('Invoice discount is not a number (up to 2 decimals).');
    billDisc = 0n;
  } else if (billDisc > subTotal) {
    errors.push('Invoice discount is more than the items total.');
    billDisc = subTotal;
  }
  const shares = allocate(billDisc, work.map((w) => w.afterLineDisc));

  const inter = !!bill.interState;
  const groups = new Map();
  const lines = work.map((w, i) => {
    const taxable = w.afterLineDisc - shares[i];
    let cgst = 0n, sgst = 0n, igst = 0n;
    if (inter) igst = divRound(taxable * w.gstBp, 10000n);
    else {
      cgst = divRound(taxable * w.gstBp, 20000n);
      sgst = cgst;
    }
    const key = w.gstBp.toString();
    const g = groups.get(key) || { gstBp: w.gstBp, taxable: 0n, cgst: 0n, sgst: 0n, igst: 0n };
    g.taxable += taxable; g.cgst += cgst; g.sgst += sgst; g.igst += igst;
    groups.set(key, g);
    return {
      gross: w.gross, lineDiscount: w.lineDisc, billDiscountShare: shares[i],
      taxable, cgst, sgst, igst, total: taxable + cgst + sgst + igst,
    };
  });

  const sum = (k) => lines.reduce((a, l) => a + l[k], 0n);
  const taxable = sum('taxable');
  const cgst = sum('cgst'), sgst = sum('sgst'), igst = sum('igst');
  const tax = cgst + sgst + igst;
  const rcm = !!bill.reverseCharge;
  const exact = taxable + (rcm ? 0n : tax);
  const rounded = divRound(exact, PAISE) * PAISE;
  const taxSummary = [...groups.values()].sort((a, b) => (a.gstBp < b.gstBp ? -1 : 1));

  return {
    ok: errors.length === 0,
    errors,
    lines,
    taxSummary,
    totals: {
      gross: sum('gross'),
      lineDiscount: sum('lineDiscount'),
      billDiscount: billDisc,
      taxable, cgst, sgst, igst,
      tax,
      reverseChargeTax: rcm ? tax : 0n,
      exact,
      roundOff: rounded - exact,
      total: rounded,
    },
  };
}

// Indian financial year label for a yyyy-mm-dd date: "2026-12-21" -> "26-27".
export function fiscalYear(isoDate) {
  const [y, m] = isoDate.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
}

// Bill number: PREFIX/FY/SEQ, at most 16 characters (CGST Rule 46(b)).
export function billNumber(prefix, fy, seq) {
  const p = (prefix || '').trim();
  const num = String(seq).padStart(4, '0');
  const n = p ? `${p}/${fy}/${num}` : `${fy}/${num}`;
  if (n.length > 16) throw new Error(`Invoice number "${n}" is longer than 16 characters. Use a shorter prefix.`);
  return n;
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigits(n) {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
}
function threeDigits(n) {
  const h = Math.floor(n / 100), r = n % 100;
  return [h ? ONES[h] + ' Hundred' : '', r ? twoDigits(r) : ''].filter(Boolean).join(' ');
}
function wordsOf(n) {
  if (n === 0n) return 'Zero';
  const parts = [];
  const crore = n / 10000000n;
  n %= 10000000n;
  const lakh = Number(n / 100000n); n %= 100000n;
  const thousand = Number(n / 1000n); n %= 1000n;
  const rest = Number(n);
  if (crore) parts.push(wordsOf(crore) + ' Crore');
  if (lakh) parts.push(twoDigits(lakh) + ' Lakh');
  if (thousand) parts.push(twoDigits(thousand) + ' Thousand');
  if (rest) parts.push(threeDigits(rest));
  return parts.join(' ');
}

// Paise -> "Rupees One Thousand Two Hundred and Fifty Paise Only".
export function amountInWords(p) {
  const rupees = p / PAISE, paise = Number(p % PAISE);
  let s = 'Rupees ' + wordsOf(rupees);
  if (paise) s += ' and ' + twoDigits(paise) + ' Paise';
  return s + ' Only';
}
