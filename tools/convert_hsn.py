"""Convert mhdstk/gst-master-data master_hsn_sac.json into BillDesk's compact file.

Output: {"source", "license", "rows": [[code, desc], ...]} sorted by code.
Upper-case descriptions are turned into sentence case for readability.
"""
import json
import re
import sys

src, out = sys.argv[1], sys.argv[2]
data = json.load(open(src, encoding="utf-8"))


def tidy(s):
    s = re.sub(r"\s+", " ", (s or "").strip()).rstrip(" :;-.")
    letters = [c for c in s if c.isalpha()]
    if letters and sum(c.isupper() for c in letters) / len(letters) > 0.8:
        s = s.lower()
        s = s[:1].upper() + s[1:]
    return s


rows = []
goods99 = 0
for r in data:
    code = r["code"].strip()
    if not code.isdigit():
        continue
    if r["type"] == "goods" and code.startswith("99"):
        goods99 += 1
    rows.append([code, tidy(r["desc"])])
rows.sort(key=lambda x: x[0])
json.dump(
    {
        "source": "GST HSN/SAC master (HSN_SAC.xlsx) via github.com/mhdstk/gst-master-data, MIT licence",
        "rows": rows,
    },
    open(out, "w", encoding="utf-8"),
    ensure_ascii=False,
    separators=(",", ":"),
)
print("rows", len(rows), "goods starting 99:", goods99)
