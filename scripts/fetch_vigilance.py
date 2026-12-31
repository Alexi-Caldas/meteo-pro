import json
import os
import sys
import urllib.request
from datetime import datetime, timezone

URL = "https://public-api.meteofrance.fr/public/DPVigilance/v1/cartevigilance/encours"
OUT = os.path.join(os.path.dirname(__file__), "..", "alerts.json")


def dept_code(domain_id):
    d = str(domain_id).upper()
    if len(d) == 2 and (d.isdigit() or d in ("2A", "2B")):
        return d
    if len(d) == 4 and d.endswith("10"):
        return d[:2]
    return None


def parse_period(period):
    depts = {}
    for tl in (period.get("timelaps") or {}).get("domain_ids", []):
        code = dept_code(tl.get("domain_id", ""))
        if not code:
            continue
        d = depts.setdefault(code, {"color": 1, "phenomena": {}})
        d["color"] = max(d["color"], int(tl.get("max_color_id") or 1))
        for ph in tl.get("phenomenon_items", []):
            pid = int(ph.get("phenomenon_id") or 0)
            col = int(ph.get("phenomenon_max_color_id") or 1)
            if pid:
                d["phenomena"][pid] = max(d["phenomena"].get(pid, 1), col)
    for d in depts.values():
        d["phenomena"] = [{"id": k, "color": v} for k, v in sorted(d["phenomena"].items(), key=lambda x: -x[1])]
    return {"depts": depts}


def main():
    key = os.environ.get("MF_API_KEY", "").strip()
    if not key:
        sys.exit("MF_API_KEY manquant : ajoute le secret dans GitHub.")
    req = urllib.request.Request(URL, headers={"apikey": key, "accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.load(r)

    periods = (data.get("product") or {}).get("periods") or []
    out = {"source": "Météo-France"}
    if len(periods) > 0:
        out["today"] = parse_period(periods[0])
    if len(periods) > 1:
        out["tomorrow"] = parse_period(periods[1])

    try:
        old = json.load(open(OUT, encoding="utf-8"))
    except Exception:
        old = {}
    if old.get("today") == out.get("today") and old.get("tomorrow") == out.get("tomorrow") and old.get("updated"):
        print("Aucun changement.")
        return
    out["updated"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print("alerts.json mis à jour.")


if __name__ == "__main__":
    main()
