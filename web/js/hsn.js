// HSN (goods) and SAC (services) code search.
// Data: the government HSN/SAC master (HSN_SAC.xlsx) converted to JSON by
// github.com/mhdstk/gst-master-data (MIT licence), stored in data/hsn-sac.json
// so search works offline and needs no third-party service.

// Everyday words and the formal terms the official list uses instead.
const SYNONYMS = {
  chair: ['seat'], sofa: ['seat'], almirah: ['furniture', 'cupboard'], cupboard: ['furniture'], table: ['furniture'],
  phone: ['telephone'], mobile: ['telephone'], laptop: ['portable automatic data processing'],
  computer: ['automatic data processing'], tv: ['television'], fridge: ['refrigerator'], ac: ['air conditioning'],
  bike: ['motorcycle', 'bicycle'], cement: ['portland cement'], rice: ['rice'], repair: ['repair', 'maintenance'],
};

let loading = null;
let rows = null; // [{ code, desc, path, hay, service }]
let byCode = null;

export const ready = () => !!rows;

export function load() {
  if (!loading) {
    loading = fetch(new URL('../data/hsn-sac.json', import.meta.url))
      .then((r) => {
        if (!r.ok) throw new Error('Could not load the HSN/SAC list.');
        return r.json();
      })
      .then((data) => {
        byCode = new Map(data.rows.map(([c, d]) => [c, d]));
        rows = data.rows.map(([code, desc]) => {
          const parents = [2, 4, 6].filter((n) => n < code.length).map((n) => byCode.get(code.slice(0, n))).filter(Boolean);
          const near = [4, 6].filter((n) => n < code.length).map((n) => byCode.get(code.slice(0, n))).filter(Boolean);
          return {
            code, desc,
            path: near.join(' › '),
            hay: (parents.join(' ') + ' ' + desc).toLowerCase(),
            service: code.startsWith('99'),
          };
        });
        return rows;
      })
      .catch((e) => { loading = null; throw e; });
  }
  return loading;
}

// Codes that can go on a bill: goods 4, 6 or 8 digits; services 6 digits.
export function selectable(r) {
  return r.service ? r.code.length === 6 : [4, 6, 8].includes(r.code.length);
}

export async function search(text, limit = 40) {
  await load();
  const q = text.trim().toLowerCase();
  if (!q) return [];
  if (/^\d+$/.test(q)) {
    return rows.filter((r) => r.code.startsWith(q) && selectable(r)).slice(0, limit);
  }
  const words = q.split(/\s+/).filter((w) => w.length > 1);
  if (!words.length) return [];
  // Also match the singular of a plural ("chairs" finds "chair"), and the
  // formal word the official list uses for common shop words. Short words
  // (like "tv") must match a whole word.
  const stems = words.map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
  const tests = stems.map((w) => [w, ...(SYNONYMS[w] || [])].map((a) => (a.length <= 3
    ? ((re) => (t) => re.test(t))(new RegExp('\\b' + a.replace(/[^a-z0-9]/g, '') + '\\b'))
    : (t) => t.includes(a))));
  const has = (text, k) => tests[k].some((f) => f(text));
  // Rare words say more than common ones ("seat" beats "office").
  const weight = tests.map((_, k) => {
    let df = 0;
    for (const r of rows) if (has(r.hay, k)) df++;
    return df ? Math.log(rows.length / df) : 0;
  });
  const all = [];
  const some = [];
  for (const r of rows) {
    if (!selectable(r)) continue;
    let found = 0;
    let score = 0;
    const d = r.desc.toLowerCase();
    tests.forEach((_, k) => {
      if (!has(r.hay, k)) return;
      found++;
      score -= weight[k] * 100 + (has(d, k) ? 30 : 0);
    });
    if (!found) continue;
    score += r.code.length; // broader codes first
    (found === tests.length ? all : some).push([r, score]);
  }
  const byScore = (a, b) => a[1] - b[1] || a[0].code.localeCompare(b[0].code);
  if (all.length) return all.sort(byScore).slice(0, limit).map((x) => x[0]);
  // Nothing has every word: offer the closest codes, marked as partial.
  return some.sort(byScore).slice(0, limit).map((x) => ({ ...x[0], partial: true }));
}

export async function describe(code) {
  await load();
  const r = rows.find((x) => x.code === code);
  return r ? (r.path ? r.path + ' › ' : '') + r.desc : '';
}
