#!/usr/bin/env python3
"""Greenwood Outlaws: rig the generated base bodies with Tripo (biped skeleton), so
gear can be skinned or attached to the same bones.

Rigs every assets/greenwood/<dir>/<id>/ that has model.glb + meta.json and no
rigged.glb yet. Input is the original text-to-model task id (no re-upload); if
Tripo rejects that (expired outputs), the local model.glb is uploaded instead.
Same request as apps/server/src/services/tripo3d.ts rigModel (biped v1.0, spec tripo).

Charge-safe like generate.py: the rig task id goes to state-rig-<dir>/<id>.json
before polling, so a re-run resumes it and never submits the same body twice.

  TRIPO_API_KEY=tsk_... python3 scripts/greenwood-models/rig.py --sample 3
  TRIPO_API_KEY=tsk_... python3 scripts/greenwood-models/rig.py --all
  TRIPO_API_KEY=tsk_... python3 scripts/greenwood-models/rig.py --ids gw-char-001-archer-f
Then: pnpm tsx scripts/greenwood-models/publish-to-wiki.ts --rigged --live --commit
"""
import argparse
import concurrent.futures as cf
import json
import os
import sys
import time
import urllib.request
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from generate import BASE, ROOT, OutOfCredits, api, balance, download  # noqa: E402

RIG_MODEL = os.environ.get("GW_RIG_MODEL", "v1.0-20240301")  # biped rig model
SPEC = os.environ.get("GW_RIG_SPEC", "tripo")  # bone naming: tripo | mixamo; v3 adds unity | unreal | actorcore | vrm
RIG_V3 = "v3.0-20260909"  # better humanoid rigs, but not the 41-bone skeleton the existing cast was dressed on


def upload(path, key):
    """Multipart POST /files → file_token."""
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"model.glb\"\r\n"
            f"Content-Type: model/gltf-binary\r\n\r\n").encode() + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(BASE + "/files", data=body, method="POST", headers={
        "Authorization": f"Bearer {key}", "Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=600) as r:
        tok = json.load(r).get("data", {}).get("file_token")
    if not tok:
        raise RuntimeError("upload returned no file_token")
    return tok


def submit(inp, key):
    return api("POST", "/animations/rig", key, {
        "input": inp, "model": RIG_MODEL, "rig_type": "biped", "spec": SPEC, "out_format": "glb",
    }, tries=1)["data"]["task_id"]


def rig_check(d, meta, key):
    """Tripo's free check. Returns None when the body can be rigged as a biped, else the reason."""
    def ask(inp):
        return api("POST", "/animations/rig-check", key, {"input": inp}, tries=1)["data"]["task_id"]
    try:
        tid = ask(meta["task_id"])
    except RuntimeError as e:
        if "HTTP 4" not in str(e):
            raise
        tid = ask(upload(d / "model.glb", key))
    end = time.time() + 600
    while (t := api("GET", f"/tasks/{tid}", key)["data"]).get("status") != "success":
        if t.get("status") in ("failed", "cancelled", "banned", "expired") or time.time() > end:
            return f"check {t.get('status')}"
        time.sleep(3)
    o = t.get("output") or {}
    return None if o.get("riggable") and o.get("rig_type") == "biped" else f"riggable={o.get('riggable')}, type={o.get('rig_type')}"


def rig_one(d, key, state_dir):
    meta_p = d / "meta.json"
    meta = json.loads(meta_p.read_text())
    sid = meta["id"]
    if (d / "rigged.glb").exists():
        return sid, "skip"
    sf = state_dir / f"{sid}.json"
    st = json.loads(sf.read_text()) if sf.exists() else {}
    if RIG_MODEL == RIG_V3 and meta.get("rig") and not st.get("task_id"):
        return sid, "SKIP: already rigged on the old skeleton; its clothes and clips depend on it"
    if not st.get("task_id"):
        if RIG_MODEL == RIG_V3 and (why := rig_check(d, meta, key)):
            return sid, f"NOT RIGGABLE ({why}); nothing was charged"
        try:
            tid = submit(meta["task_id"], key)
            src = "task"
        except OutOfCredits:
            raise
        except RuntimeError as e:
            # A rejected POST creates no task and costs nothing: retry from the file.
            if "HTTP 4" not in str(e):
                raise
            tid = submit(upload(d / "model.glb", key), key)
            src = "upload"
        st = {"task_id": tid, "source": src, "submitted": time.time()}
        sf.write_text(json.dumps(st))
    tid = st["task_id"]
    deadline = time.time() + 1800
    while True:
        task = api("GET", f"/tasks/{tid}", key)["data"]
        s = task.get("status")
        if s == "success":
            break
        if s in ("failed", "cancelled", "banned", "expired") or time.time() > deadline:
            st.update(status=s or "timeout",
                      error=f"{task.get('error_code')} {task.get('error_message') or ''}".strip())
            # Drop the task id so a re-run submits again (a failed task is not charged).
            st.pop("task_id")
            sf.write_text(json.dumps(st))
            return sid, f"FAILED ({s} {st['error']}, task {tid})"
        time.sleep(4)
    o = task.get("output") or {}
    url = o.get("model_url") or o.get("model") or (o.get("model_urls") or [None])[0]
    if not url:
        return sid, f"FAILED (no model url in output: {list(o)})"
    download(url, d / "rigged.glb")
    meta["rig"] = {"task_id": tid, "rig_type": "biped", "model": RIG_MODEL, "spec": SPEC,
                   "credits_consumed": task.get("credits_consumed")}
    meta.pop("rigged_glb_url", None)  # stale if re-rigged; publish writes the new one
    meta_p.write_text(json.dumps(meta, indent=2) + "\n")
    st["status"] = "success"
    sf.write_text(json.dumps(st))
    return sid, f"ok ({task.get('credits_consumed')} credits)"


def main():
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--sample", type=int)
    g.add_argument("--all", action="store_true")
    g.add_argument("--ids")
    ap.add_argument("--dir", default="characters", help="assets/greenwood/<dir> (default characters)")
    ap.add_argument("--jobs", type=int, default=4)
    ap.add_argument("--v3", action="store_true", help="rig v3.0, for NEW characters only")
    ap.add_argument("--spec", help="bone names: tripo, mixamo; with --v3 also unity, unreal, actorcore, vrm")
    a = ap.parse_args()
    global RIG_MODEL, SPEC
    RIG_MODEL, SPEC = RIG_V3 if a.v3 else RIG_MODEL, a.spec or SPEC

    key = os.environ.get("TRIPO_API_KEY", "")
    if not key.startswith("tsk_"):
        sys.exit("TRIPO_API_KEY must be the Tripo secret key (starts with tsk_)")
    root = ROOT / "assets" / "greenwood" / a.dir
    state_dir = ROOT / "assets" / "greenwood" / f"state-rig-{a.dir}"
    state_dir.mkdir(parents=True, exist_ok=True)
    dirs = sorted(p for p in root.iterdir() if (p / "model.glb").exists() and (p / "meta.json").exists())
    if a.ids:
        want = set(a.ids.split(","))
        dirs = [p for p in dirs if p.name in want]
    todo = [p for p in dirs if not (p / "rigged.glb").exists()]
    if a.sample:
        todo = todo[: a.sample]
    bal, frozen = balance(key)
    print(f"balance {bal:.0f} credits ({frozen:.0f} frozen); rigging {len(todo)} bodies, {a.jobs} at a time")
    stop = False
    with cf.ThreadPoolExecutor(a.jobs) as ex:
        futs = {ex.submit(rig_one, p, key, state_dir): p.name for p in todo}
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
    after, _ = balance(key)
    done = sum((p / "rigged.glb").exists() for p in dirs)
    print(f"rigged {done}/{len(dirs)}; spent {bal - after:.0f} credits, {after:.0f} left")


if __name__ == "__main__":
    main()
