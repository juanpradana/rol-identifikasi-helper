#!/usr/bin/env python3
"""Convert GENERAL_REPORT_POSTEL_BY_PROVINCE XLSX -> reference-freq.json for the
ROL Identifikasi Helper extension.

Usage:  py -3.12 build_reference.py <path-to.xlsx>
Output: reference-freq.json next to this script.

The output contains data from the XLSX you provide. Do NOT commit or share
the result if it contains real license/customer data.
"""
import json
import sys
import datetime
import openpyxl

OUT = __file__.replace("build_reference.py", "reference-freq.json")

FIELDS = {
    "CLNT_NAME": "client",
    "STATUS_SIMF": "status",
    "SERVICE": "service",
    "SUBSERVICE": "subservice",
    "STN_NAME": "station",
    "CALLSIGN": "callsign",
    "EMIS_CLASS_1": "emission",
    "BWIDTH": "bwidth",
    "PROVINCE": "province",
    "CITY": "city",
    "VALIDITY_DATE": "validity",
}

MAX_PER_FREQ = 25
VALID_STATUSES = {"granted", "granted (under modification)"}


def norm_freq(v):
    try:
        f = float(str(v).replace(",", ".").strip())
    except (TypeError, ValueError):
        return None
    if f <= 0:
        return None
    s = f"{f:.4f}".rstrip("0").rstrip(".")
    return s


def main(src):
    wb = openpyxl.load_workbook(src, read_only=True, data_only=True)
    ws = wb[wb.sheetnames[0]]
    rows = ws.iter_rows(values_only=True)
    header = [str(h).strip() if h is not None else "" for h in next(rows)]
    idx = {}
    for i, name in enumerate(header):
        if name in FIELDS:
            idx[name] = i
    missing = set(FIELDS) - set(idx)
    if missing:
        print("WARNING: missing columns:", sorted(missing))
    freq_idx = header.index("FREQ")
    pair_idx = header.index("FREQ_PAIR")

    freqs = {}
    total = 0
    decimals = {}
    dedup = {}

    def add(freq_raw, row, is_pair=False):
        key = norm_freq(freq_raw)
        if key is None:
            return
        decimals[len(key.split(".")[1]) if "." in key else 0] = (
            decimals.get(len(key.split(".")[1]) if "." in key else 0, 0) + 1
        )
        entry = {}
        for col, fld in FIELDS.items():
            v = row[idx[col]] if col in idx and idx[col] < len(row) else None
            if v is not None:
                s = str(v).strip()
                if s:
                    entry[fld] = s
        if is_pair:
            entry["pair"] = True
        key2 = (key, entry.get("client"), entry.get("status"), entry.get("station"))
        if key2 in dedup:
            return
        dedup[key2] = True
        bucket = freqs.setdefault(key, [])
        bucket.append(entry)

    for row in rows:
        if row is None or row[freq_idx] is None:
            continue
        total += 1
        add(row[freq_idx], row)
        if pair_idx < len(row) and row[pair_idx] not in (None, ""):
            pair = norm_freq(row[pair_idx])
            own = norm_freq(row[freq_idx])
            if pair and pair != own:
                add(row[pair_idx], row, is_pair=True)

    # sort: registered first, then alphabetical; cap per freq
    for key, bucket in freqs.items():
        bucket.sort(
            key=lambda e: (
                0 if e.get("status", "").lower() in VALID_STATUSES else 1,
                e.get("client", ""),
                e.get("station", ""),
            )
        )
        if len(bucket) > MAX_PER_FREQ:
            freqs[key] = bucket[:MAX_PER_FREQ]
            freqs[key].append({"truncated": len(bucket) - MAX_PER_FREQ})

    out = {
        "source": src.replace("\\", "/").split("/")[-1],
        "generated_at": datetime.datetime.now().isoformat(timespec="seconds"),
        "total_rows": total,
        "freq_count": len(freqs),
        "freqs": freqs,
    }
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    print("wrote", OUT)
    print("rows:", total, "freqs:", len(freqs))
    print("decimal lengths:", dict(sorted(decimals.items())))
    multi = sum(1 for b in freqs.values() if len(b) > 1)
    print("freqs with >1 entry:", multi)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("usage: py -3.12 build_reference.py <path-to.xlsx>")
        sys.exit(1)
    main(sys.argv[1])
