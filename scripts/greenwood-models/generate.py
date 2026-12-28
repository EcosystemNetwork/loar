#!/usr/bin/env python3
"""Greenwood Outlaws: generate textured GLBs for catalog.json with Tripo v3 text-to-model.

Same request shape as apps/server/src/services/tripo3d.ts (v3.1 geometry, v3.5
texture, PBR, detailed texture, auto_size). ~30 credits per item.

Resumable and charge-safe: a submitted task id is written to state/<id>.json before
polling, so a re-run resumes that task and never submits the same item twice.

  TRIPO_API_KEY=tsk_... python3 scripts/greenwood-models/generate.py --sample 10
  TRIPO_API_KEY=tsk_... python3 scripts/greenwood-models/generate.py --all
  python3 scripts/greenwood-models/generate.py --review     # rebuild review.html only
"""
import argparse
import concurrent.futures as cf
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("LOAR_ROOT", HERE.parent.parent))
CATALOG = HERE / "catalog.json"
OUT = ROOT / "assets" / "greenwood" / "models"
STATE = ROOT / "assets" / "greenwood" / "state"
FACE_LIMIT = int(os.environ.get("GW_FACE_LIMIT", "30000"))
CREDITS_PER_ITEM = 30
BASE = os.environ.get("TRIPO_API_HOST", "https://openapi.tripo3d.ai").rstrip("/") + "/v3"


class OutOfCredits(Exception):
    pass


def api(method, path, key, body=None, tries=6):
    """v3 call. Retries GETs on transient errors. Retries a POST only on 429
    (codes 1007 rate / 2000 concurrency): Tripo rejected it, so no task was
    created and no charge made. Honors Retry-After, then X-RateLimit-Reset."""
    data = json.dumps(body).encode() if body is not None else None
    for attempt in range(1, tries + 1):
        req = urllib.request.Request(BASE + path, data=data, method=method, headers={
            "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            txt = e.read().decode(errors="replace")
            try:
                code = json.loads(txt).get("code")
            except ValueError:
                code = None
            if code == 2010:
                raise OutOfCredits(txt)
            retryable = e.code == 429 or (method == "GET" and e.code in (500, 502, 503, 504))
            if retryable and attempt < tries:
                wait = min(2 ** (attempt - 1), 32)
                ra = e.headers.get("Retry-After")
                reset = e.headers.get("X-RateLimit-Reset")
                if ra and ra.isdigit():
                    wait = min(int(ra), 60)
                elif reset and reset.isdigit():
                    wait = max(1, min(int(reset) - int(time.time()), 60))
                time.sleep(wait)
                continue
            hint = {2008: " (content policy: reword the prompt)", 2015: " (model version retired)",
                    1004: " (invalid parameter)"}.get(code, "")
            raise RuntimeError(f"HTTP {e.code} code={code}{hint} {path}: {txt[:300]}")
        except urllib.error.URLError:
            if method == "GET" and attempt < tries:
                time.sleep(min(2 ** attempt, 32))
                continue
            raise


def balance(key):
    d = api("GET", "/account/balance", key)["data"]
    return float(d.get("balance", 0)), float(d.get("frozen", 0))


def download(url, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url, timeout=300) as r, open(tmp, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    tmp.rename(dest)


def run_item(it, key):
    sid = it["id"]
    d = OUT / sid
    if (d / "model.glb").exists():
        return sid, "skip"
    sf = STATE / f"{sid}.json"
    st = json.loads(sf.read_text()) if sf.exists() else {}
    if not st.get("task_id"):
        body = {
            "prompt": it["prompt"][:1024],
            "negative_prompt": it["negative_prompt"],
            "model": "v3.1-20260211",
            "texture": True,
            "pbr": True,
            "texture_version": "v3.5-20260815",
            "texture_quality": "detailed",
            "geometry_quality": "standard",
            "auto_size": True,
            "face_limit": FACE_LIMIT,  # v3.x: keep >= 20,000
            "delight": True,  # strip baked lighting so props sit right in a lit scene
        }
        for k in ("model_seed", "texture_seed"):
            if it.get(k) is not None:
                body[k] = it[k]
        res = api("POST", "/generation/text-to-model", key, body, tries=1)
        st = {"task_id": res["data"]["task_id"], "submitted": time.time()}
        sf.write_text(json.dumps(st))
    tid = st["task_id"]
    deadline = time.time() + 1800
    while True:
        task = api("GET", f"/tasks/{tid}", key)["data"]
        s = task.get("status")
        if s == "success":
            break
        if s in ("failed", "cancelled", "banned", "expired") or time.time() > deadline:
            st["status"] = s or "timeout"
            st["error"] = f"{task.get('error_code')} {task.get('error_message') or ''}".strip()
            sf.write_text(json.dumps(st))
            return sid, f"FAILED ({s} {st['error']}, task {tid})"
        time.sleep(4)
    if task.get("files_expired"):
        return sid, f"FAILED (outputs expired, task {tid}: regenerate)"
    o = task.get("output") or {}
    url = o.get("model_url") or (o.get("model_urls") or [None])[0] or o.get("pbr_model")
    if not url:
        return sid, f"FAILED (no model url in output: {list(o)})"
    download(url, d / "model.glb")
    img = o.get("rendered_image_url")
    if img:
        try:
            ext = Path(img.split("?")[0]).suffix or ".webp"
            download(img, d / f"preview{ext}")
        except Exception:
            pass
    meta = {k: it[k] for k in ("id", "name", "category", "slot", "faction", "rarity", "prompt")}
    meta["task_id"] = tid
    meta["credits_consumed"] = task.get("credits_consumed")
    meta["settings"] = {"model": "v3.1-20260211", "texture_version": "v3.5-20260815",
                        "texture_quality": "detailed", "face_limit": FACE_LIMIT, "pbr": True}
    (d / "meta.json").write_text(json.dumps(meta, indent=2))
    st["status"] = "success"
    sf.write_text(json.dumps(st))
    return sid, "ok"


def pick_sample(items, n):
    """Round-robin across categories so the sample covers gear and props."""
    by = {}
    for it in items:
        by.setdefault(it["category"], []).append(it)
    order = ["weapon", "prop", "shield", "helmet", "torso", "prop", "weapon", "back", "quiver",
             "feet", "hands", "arms", "legs", "prop"]
    out, used = [], set()
    while len(out) < n:
        progressed = False
        for c in order:
            for it in by.get(c, []):
                if it["id"] not in used:
                    out.append(it); used.add(it["id"]); progressed = True
                    break
            if len(out) >= n:
                break
        if not progressed:
            break
    return out


def write_review(items):
    done = [it for it in items if (OUT / it["id"] / "model.glb").exists()]
    cards = "\n".join(f"""
  <figure>
    <model-viewer src="{OUT.name}/{it['id']}/model.glb" camera-controls auto-rotate
      shadow-intensity="1" exposure="1.1" loading="lazy"></model-viewer>
    <figcaption><b>{it['name']}</b><span class="r {it['rarity']}">{it['rarity']}</span>
      <small>{it['category']} · {it['slot']} · {it['id']}</small>
      <details><summary>prompt</summary>{it['prompt']}</details></figcaption>
  </figure>""" for it in done)
    html = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>Greenwood models review</title>
<script type="module" src="https://ajax.googleapis.com/ajax/libs/model-viewer/4.0.0/model-viewer.min.js"></script>
<style>
body{{margin:0;padding:24px;background:#1b1f17;color:#e9e3d0;font:14px/1.4 system-ui,sans-serif}}
h1{{font-weight:600;margin:0 0 16px}}
main{{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px}}
figure{{margin:0;background:#262b20;border-radius:10px;overflow:hidden}}
model-viewer{{width:100%;height:280px;background:radial-gradient(#3a4230,#20241b)}}
figcaption{{padding:10px 12px;display:grid;gap:4px}}
small{{color:#a9a48f}} details{{color:#c8c2ad;font-size:12px}}
.r{{justify-self:start;font-size:11px;padding:1px 8px;border-radius:99px;background:#444}}
.uncommon{{background:#2f6b3a}}.rare{{background:#2c5a8a}}.epic{{background:#6b3a8a}}.legendary{{background:#9a7420}}
</style></head><body><h1>Greenwood models: {len(done)} of {len(items)}</h1><main>{cards}
</main></body></html>"""
    p = OUT.parent / ("review.html" if OUT.name == "models" else f"review-{OUT.name}.html")
    p.write_text(html)
    return p, len(done)


def main():
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--sample", type=int, help="generate N items spread across categories")
    g.add_argument("--all", action="store_true")
    g.add_argument("--ids", help="comma-separated catalog ids")
    g.add_argument("--review", action="store_true", help="only rebuild review.html")
    ap.add_argument("--jobs", type=int, default=4)
    ap.add_argument("--catalog", help="catalog JSON (default catalog.json)")
    ap.add_argument("--out", help="output dir under assets/greenwood (default models)")
    a = ap.parse_args()
    global CATALOG, OUT, STATE
    if a.catalog:
        CATALOG = Path(a.catalog).resolve()
    if a.out:
        OUT = ROOT / "assets" / "greenwood" / a.out
        STATE = ROOT / "assets" / "greenwood" / f"state-{a.out}"

    items = json.loads(CATALOG.read_text())["items"]
    if a.review:
        done_ids = {p.name for p in OUT.iterdir()} if OUT.exists() else set()
        p, n = write_review([it for it in items if it["id"] in done_ids])
        print(f"review: {p} ({n} models)")
        return
    if a.sample:
        todo = pick_sample(items, a.sample)
    elif a.ids:
        want = set(a.ids.split(","))
        todo = [it for it in items if it["id"] in want]
    else:
        todo = items
    key = os.environ.get("TRIPO_API_KEY", "")
    if not key.startswith("tsk_"):
        sys.exit("TRIPO_API_KEY must be the Tripo secret key (starts with tsk_)")
    OUT.mkdir(parents=True, exist_ok=True)
    STATE.mkdir(parents=True, exist_ok=True)

    pending = [it for it in todo if not (OUT / it["id"] / "model.glb").exists()]
    need = CREDITS_PER_ITEM * len([it for it in pending if not (STATE / f"{it['id']}.json").exists()])
    bal, frozen = balance(key)
    print(f"balance {bal:.0f} credits ({frozen:.0f} frozen); this run needs ~{need}")
    if bal < need:
        sys.exit("not enough credits for this run: top up at platform.tripo3d.ai or pass fewer items")
    print(f"generating {len(pending)} models, {a.jobs} at a time")
    stop = False
    with cf.ThreadPoolExecutor(a.jobs) as ex:
        futs = {ex.submit(run_item, it, key): it["id"] for it in todo}
        for f in cf.as_completed(futs):
            try:
                sid, msg = f.result()
            except OutOfCredits:
                sid, msg, stop = futs[f], "OUT OF CREDITS", True
            except Exception as e:  # noqa: BLE001
                sid, msg = futs[f], f"ERROR {e}"
            print(f"[{msg}] {sid}", flush=True)
            if stop:
                for other in futs:
                    other.cancel()
    p, n = write_review(todo)
    print(f"review: {p} ({n}/{len(todo)} models)")


if __name__ == "__main__":
    main()
