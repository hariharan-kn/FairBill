// GST reference data and checks.

export const STATES = [
  ['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'],
  ['05', 'Uttarakhand'], ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'],
  ['10', 'Bihar'], ['11', 'Sikkim'], ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'],
  ['15', 'Mizoram'], ['16', 'Tripura'], ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'],
  ['20', 'Jharkhand'], ['21', 'Odisha'], ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'],
  ['24', 'Gujarat'], ['26', 'Dadra and Nagar Haveli and Daman and Diu'], ['27', 'Maharashtra'],
  ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'], ['32', 'Kerala'], ['33', 'Tamil Nadu'],
  ['34', 'Puducherry'], ['35', 'Andaman and Nicobar Islands'], ['36', 'Telangana'],
  ['37', 'Andhra Pradesh'], ['38', 'Ladakh'], ['97', 'Other Territory'],
];

const STATE_NAME = new Map(STATES);
export function stateName(code) {
  return STATE_NAME.get(code) || '';
}

// Rates notified under GST (0.1 and 1.5 are special rates; 12 and 28 are the
// slabs used before September 2025, kept for older stock and records).
export const GST_RATES = ['0', '0.1', '0.25', '1.5', '3', '5', '12', '18', '28', '40'];

// Unit Quantity Codes (UQC) from the GST portal's official list.
export const UNITS = [
  ['BAG', 'Bags'], ['BAL', 'Bale'], ['BDL', 'Bundles'], ['BKL', 'Buckles'], ['BOU', 'Billion of units'],
  ['BOX', 'Box'], ['BTL', 'Bottles'], ['BUN', 'Bunches'], ['CAN', 'Cans'], ['CBM', 'Cubic meters'],
  ['CCM', 'Cubic centimeters'], ['CMS', 'Centimeters'], ['CTN', 'Cartons'], ['DOZ', 'Dozens'], ['DRM', 'Drums'],
  ['GGK', 'Great gross'], ['GMS', 'Grammes'], ['GRS', 'Gross'], ['GYD', 'Gross yards'], ['KGS', 'Kilograms'],
  ['KLR', 'Kilolitre'], ['KME', 'Kilometre'], ['LTR', 'Litres'], ['MLT', 'Millilitre'], ['MTR', 'Meters'],
  ['MTS', 'Metric ton'], ['NOS', 'Numbers'], ['OTH', 'Others'], ['PAC', 'Packs'], ['PCS', 'Pieces'],
  ['PRS', 'Pairs'], ['QTL', 'Quintal'], ['ROL', 'Rolls'], ['SET', 'Sets'], ['SQF', 'Square feet'],
  ['SQM', 'Square meters'], ['SQY', 'Square yards'], ['TBS', 'Tablets'], ['TGM', 'Ten gross'],
  ['THD', 'Thousands'], ['TON', 'Tonnes'], ['TUB', 'Tubes'], ['UGS', 'US gallons'], ['UNT', 'Units'],
  ['YDS', 'Yards'],
];

// GST rate in percent: 0 to 100, up to 2 decimals. Returns an error or ''.
export function checkGstRate(raw) {
  const s = String(raw ?? '').trim();
  if (s === '') return 'GST % is required (use 0 for exempt or nil-rated).';
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return 'GST % must be a number with up to 2 decimals.';
  const n = Number(s);
  if (n < 0 || n > 100) return 'GST % must be between 0 and 100.';
  if (!GST_RATES.some((r) => Number(r) === n)) return `${s}% is not a GST rate. Use one of: ${GST_RATES.join(', ')}.`;
  return '';
}

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_RE = /^[0-9]{2}[A-Z0-9]{10}[1-9A-Z]Z[0-9A-Z]$/;

// Returns an error message, or '' when the GSTIN is valid (or empty).
export function checkGSTIN(raw) {
  const g = (raw || '').trim().toUpperCase();
  if (!g) return '';
  if (!GSTIN_RE.test(g)) return 'GSTIN must be 15 characters like 33ABCDE1234F1Z5.';
  if (!STATE_NAME.has(g.slice(0, 2))) return `GSTIN starts with ${g.slice(0, 2)}, which is not a state code.`;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(g[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(v / 36) + (v % 36);
  }
  const check = CHARS[(36 - (sum % 36)) % 36];
  if (check !== g[14]) return 'GSTIN check digit is wrong. Please check for a typing mistake.';
  return '';
}

// HSN for goods: 4, 6 or 8 digits. SAC for services: 6 digits starting 99.
export function checkCode(kind, raw) {
  const c = (raw || '').trim();
  if (!c) return '';
  if (kind === 'service') {
    return /^99\d{4}$/.test(c) ? '' : 'SAC code is 6 digits starting with 99.';
  }
  return /^(\d{4}|\d{6}|\d{8})$/.test(c) ? '' : 'HSN code is 4, 6 or 8 digits.';
}
