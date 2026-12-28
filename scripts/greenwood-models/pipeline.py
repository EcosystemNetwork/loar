#!/usr/bin/env python3
"""Drawing-first Tripo pipeline: drawing -> 4 views -> 3D -> retopology -> model.glb for gameprep.

  python3 pipeline.py status
  python3 pipeline.py run --ids gw-101-laced-jerkin                     # shows the price, spends nothing
  python3 pipeline.py run --ids gw-101-laced-jerkin --max-credits 5     # spends at most 5 credits ($0.05)
  python3 pipeline.py approve --ids gw-101-laced-jerkin                 # after LOOKING at the pictures

`run` stops twice for a person to look: after the drawing and after the four views. Changing a picture after
approving it cancels the approval. You can put your own drawing.png or view-*.png in the work folder.

Designs come from designs.json. Work files: assets/greenwood/pipeline/<id>/. Result: assets/greenwood/models/<id>/
(characters/<id>/ for "kind": "character"), ready for gameprep_all.py. LOAR_ROOT picks the checkout, as in gameprep.

Charge-safe: a task id is saved before waiting, so running again resumes and does not pay twice. If the connection
drops while a job is being sent, the run stops until you check the Tripo task history (then --resubmit).
"""
import argparse
import hashlib
import json
import os
import struct
import sys
import time
import urllib.request
import uuid
from pathlib import Path

from gameprep_all import GW, item_spec
from generate import BASE, api, balance, download

HERE = Path(__file__).resolve().parent
VIEWS = ("front", "left", "back", "right")
TEXTURE = {"texture": True, "pbr": True, "texture_version": "v3.5-20260815", "texture_quality": "standard", "delight": True}
# Prices in credits (1 credit = $0.01), developers.tripo3d.ai/en/pricing, checked 2026-12-27.
PRICE = {"drawing": 5, "views": 10, "retopo": 35}
ROUTES = {
    "detailed": {"credits": 40, "retopo": True, "body": {"model": "v3.5-20261108", "face_limit": 150000}},
    "soft": {"credits": 110, "retopo": False, "body": {"model": "P2-20260801"}},
    "light": {"credits": 50, "retopo": False, "body": {"model": "P1-20260311"}},
}
STYLE = ("Concept drawing of a single game asset: {p}. Straight front view, orthographic, whole object in frame and "
         "centred on a plain light grey background, even flat lighting without cast shadows. Stylized hand-painted "
         "medieval fantasy, clear readable shapes.")
WORN = " The clothing is empty and keeps its worn shape in a relaxed A-pose: no person, no mannequin, no stand."
BODY = " Full body standing in an A-pose, arms and legs clearly apart, empty hands, nothing held."


class Stop(Exception):
    pass


def target_tris(it):
    return 20000 if it.get("kind") == "character" else item_spec(it["id"])["lods"][0]


def drawing_prompt(it):
    extra = BODY if it.get("kind") == "character" else WORN if it["slot"] in (
        "torso", "head", "feet", "hands", "arms", "legs", "back") else ""
    return STYLE.format(p=it["prompt"].rstrip(". ")) + extra


class Asset:
    def __init__(self, it):
        self.it, self.id, self.route = it, it["id"], ROUTES[it["route"]]
        self.dir = GW / "pipeline" / self.id
        self.out = GW / ("characters" if it.get("kind") == "character" else "models") / self.id
        self.sf = self.dir / "state.json"
        self.st = json.loads(self.sf.read_text()) if self.sf.exists() else {"tasks": {}, "approved": {}}

    def save(self):
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self.sf.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.st, indent=1))
        tmp.replace(self.sf)

    def pictures(self, stage):
        names = ["drawing.png"] if stage == "drawing" else [f"view-{v}.png" for v in VIEWS]
        return [self.dir / n for n in names if (self.dir / n).exists()]

    def fingerprint(self, stage):
        h = hashlib.sha256()
        for p in self.pictures(stage):
            h.update(p.name.encode() + p.read_bytes())
        return h.hexdigest()

    def has(self, stage):
        n = len(self.pictures(stage))
        return n == 1 if stage == "drawing" else n >= 2 and (self.dir / "view-front.png").exists()

    def approved(self, stage):
        return self.has(stage) and self.st["approved"].get(stage) == self.fingerprint(stage)

    def next(self):
        """The next step: a paid stage, 'approve drawing', 'approve views', or 'done'."""
        if (self.out / "model.glb").exists():
            return "done"
        if self.has("views"):
            if not self.approved("views"):
                return "approve views"
            if not (self.dir / "raw.glb").exists():
                return "model"
            return "retopo" if self.route["retopo"] else "finish"
        if not self.has("drawing"):
            return "drawing"
        return "views" if self.approved("drawing") else "approve drawing"

    def price(self, stage):
        if self.st["tasks"].get(stage, {}).get("task_id"):
            return 0  # already paid: only waits and downloads
        return self.route["credits"] if stage == "model" else PRICE.get(stage, 0)

    def request(self, stage, key):
        if stage == "drawing":
            return "/generation/text-to-image", {"model": "seedream_v5", "prompt": drawing_prompt(self.it), "size": "2048x2048"}
        if stage == "views":
            return "/generation/image-to-multiview", {"input": upload(self.dir / "drawing.png", key)}
        if stage == "model":
            body = {"inputs": [{v: upload(self.dir / f"view-{v}.png", key)} for v in VIEWS
                               if (self.dir / f"view-{v}.png").exists()], **TEXTURE, **self.route["body"]}
            body.setdefault("face_limit", target_tris(self.it))
            for k in ("model_seed", "texture_seed"):
                if self.it.get(k) is not None:
                    body[k] = self.it[k]
            return "/generation/multiview-to-model", body
        return "/mesh/decimate", {"input": upload(self.dir / "raw.glb", key), "model": "v4.0", "smart_uv": True,
                                  "bake": True, "face_limit": min(20000, target_tris(self.it))}

    def task(self, stage, key, resubmit):
        """Submit once, then wait. Returns the finished task."""
        t = self.st["tasks"].get(stage)
        if t and not t.get("task_id"):
            if not resubmit:
                raise Stop(f"the {stage} job may already have been sent (label {t['label']}). Look for it in the Tripo "
                           "task history; if it is not there, run again with --resubmit")
            t = None
        if not t:
            path, body = self.request(stage, key)
            label = f"{self.id}.{stage}.{uuid.uuid4().hex[:8]}"[-64:]
            self.st["tasks"][stage] = {"label": label}
            self.save()
            try:
                tid = api("POST", path, key, {**body, "external_task_id": label}, tries=1)["data"]["task_id"]
            except Exception as e:
                if "HTTP 4" in str(e) or type(e).__name__ == "OutOfCredits":  # rejected: no task, no charge
                    del self.st["tasks"][stage]
                    self.save()
                raise
            self.st["tasks"][stage] = t = {"label": label, "task_id": tid, "request": body}
            self.save()
        end = time.time() + 1800
        while True:
            d = api("GET", f"/tasks/{t['task_id']}", key)["data"]
            s = d.get("status")
            if s == "success":
                t["credits"] = d.get("credits_consumed")
                self.save()
                if d.get("files_expired") or not d.get("output"):
                    raise Stop(f"{stage} files expired on Tripo (kept for 7 days), task {t['task_id']}")
                return d
            if s in ("failed", "cancelled", "banned", "expired"):  # Tripo does not charge for these
                del self.st["tasks"][stage]
                self.save()
                raise Stop(f"{stage} {s}: {d.get('error_code')} {d.get('error_message') or ''} (task {t['task_id']})")
            if time.time() > end:
                raise Stop(f"{stage} still running after 30 minutes; run again to keep waiting")
            time.sleep(4)

    def step(self, stage, key, resubmit):
        if stage == "finish":
            return self.finish(self.dir / "raw.glb")
        o = self.task(stage, key, resubmit)["output"]
        if stage == "drawing":
            save_png(first_url(o, "image"), self.dir / "drawing.png")
        elif stage == "views":
            v = o.get("generate_multiview_image") or o
            got = [(n, v.get(f"{n}_view_url")) for n in VIEWS if v.get(f"{n}_view_url")]
            if len(got) < 2 or got[0][0] != "front":
                raise Stop(f"unexpected views output: {json.dumps(o)[:300]}")
            for n, url in reversed(got):  # front last, so a half-finished download is not taken as complete
                save_png(url, self.dir / f"view-{n}.png")
        elif stage == "model":
            download(first_url(o, "model"), self.dir / "raw.glb")
        else:
            download(first_url(o, "model"), self.dir / "retopo.glb")
            self.finish(self.dir / "retopo.glb")

    def finish(self, src):
        data, report = check_glb(src.read_bytes())
        limit = target_tris(self.it)
        if report["tris"] > limit * 1.25:
            report["warnings"].append(f"{report['tris']} triangles, wanted about {limit}: gameprep will decimate it")
        self.out.mkdir(parents=True, exist_ok=True)
        meta = {k: self.it.get(k) for k in ("id", "name", "category", "slot", "faction", "rarity", "prompt")}
        last = self.st["tasks"].get("retopo") or self.st["tasks"].get("model") or {}
        meta.update(task_id=last.get("task_id"), pipeline="drawing-v1", route=self.it["route"], check=report,
                    credits_consumed=sum(float(t.get("credits") or 0) for t in self.st["tasks"].values()),
                    settings={**TEXTURE, **self.route["body"], "retopology": "v4.0" if self.route["retopo"] else None})
        (self.out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
        tmp = self.out / "model.glb.part"
        tmp.write_bytes(data)
        tmp.rename(self.out / "model.glb")
        for w in report["warnings"]:
            print(f"  CHECK {self.id}: {w}")


def first_url(o, kind):
    keys = ("generated_image_url", "image_url", "generated_image", "image", "image_urls") if kind == "image" else (
        "model_url", "pbr_model", "model", "model_urls")
    for k in keys:
        v = o.get(k)
        v = v[0] if isinstance(v, list) and v else v
        if isinstance(v, str) and v.startswith("http"):
            return v
    raise Stop(f"no {kind} link in the task output: {list(o)}")


def save_png(url, dest):
    """Tripo may send JPEG or WebP: store real PNGs, which is what the upload accepts."""
    from PIL import Image
    tmp = dest.with_name(dest.stem + ".download")
    download(url, tmp)
    part = dest.with_name(dest.stem + ".part")
    Image.open(tmp).convert("RGB").save(part, "PNG")
    part.rename(dest)
    tmp.unlink()


def upload(path, key):
    b = uuid.uuid4().hex
    kind = "image/png" if path.suffix == ".png" else "model/gltf-binary"
    body = (f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{path.name}"\r\n'
            f"Content-Type: {kind}\r\n\r\n").encode() + path.read_bytes() + f"\r\n--{b}--\r\n".encode()
    req = urllib.request.Request(BASE + "/files", data=body, method="POST", headers={
        "Authorization": f"Bearer {key}", "Content-Type": f"multipart/form-data; boundary={b}"})
    with urllib.request.urlopen(req, timeout=600) as r:
        return json.load(r)["data"]["file_token"]


def check_glb(data):
    """Read the GLB, fix the black-metal export problem, and report what an engine would trip over."""
    magic, _, _ = struct.unpack_from("<4sII", data)
    if magic != b"glTF":
        raise Stop("Tripo did not return a GLB")
    n = struct.unpack_from("<I", data, 12)[0]
    g, rest, warn = json.loads(data[20:20 + n]), data[20 + n:], []
    tris = 0
    for m in g.get("meshes", []):
        for p in m["primitives"]:
            acc = g["accessors"][p["indices"] if "indices" in p else p["attributes"]["POSITION"]]
            tris += acc["count"] // 3
            if "TEXCOORD_0" not in p["attributes"]:
                warn.append("no UVs")
    if not g.get("materials"):
        warn.append("no material")
    for m in g.get("materials", []):
        pbr = m.setdefault("pbrMetallicRoughness", {})
        if "metallicRoughnessTexture" not in pbr and pbr.get("metallicFactor", 1) == 1:
            pbr["metallicFactor"] = 0  # glTF defaults to full metal, which renders black without reflections
            warn.append("fixed: material had no metal map and was set to full metal")
        if "baseColorTexture" not in pbr:
            warn.append("no colour texture")
        if "normalTexture" not in m:
            warn.append("no normal map")
    j = json.dumps(g, separators=(",", ":")).encode()
    j += b" " * (-len(j) % 4)
    out = struct.pack("<4sII", b"glTF", 2, 20 + len(j) + len(rest)) + struct.pack("<I4s", len(j), b"JSON") + j + rest
    return out, {"tris": tris, "warnings": warn}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=("status", "run", "approve"))
    ap.add_argument("--ids", help="comma-separated design ids (needed for run and approve)")
    ap.add_argument("--max-credits", type=int, default=0, help="most this run may spend; 0 only shows the price")
    ap.add_argument("--resubmit", action="store_true", help="send a job again after checking it never reached Tripo")
    a = ap.parse_args()
    items = {i["id"]: i for i in json.loads((HERE / "designs.json").read_text())["items"]}
    if a.command != "status" and not a.ids:
        ap.error("--ids is needed")
    ids = a.ids.split(",") if a.ids else list(items)
    if bad := [i for i in ids if i not in items]:
        ap.error(f"not in designs.json: {', '.join(bad)}")
    assets = [Asset(items[i]) for i in ids]

    if a.command == "status":
        for x in assets:
            print(f"{x.id:28} {x.it['route']:9} next: {x.next()}")
        return
    if a.command == "approve":
        for x in assets:
            n = x.next()
            if not n.startswith("approve "):
                print(f"{x.id}: nothing to approve (next: {n})")
                continue
            stage = n.split()[1]
            x.st["approved"][stage] = x.fingerprint(stage)
            x.save()
            print(f"{x.id}: {stage} approved")
        return

    todo = [x for x in assets if not x.next().startswith("approve") and x.next() != "done"]
    need = 0
    for x in assets:
        n = x.next()
        cost = x.price(n) + (x.price("retopo") if n == "model" and x.route["retopo"] else 0)
        need += cost
        where = f"  look in {x.dir}, then run approve" if n.startswith("approve") else ""
        print(f"{x.id}: next {n}, {cost} credits (${cost / 100:.2f}){where}")
    print(f"this run needs {need} credits (${need / 100:.2f})")
    if not todo:
        return
    if need and not a.max_credits:
        print("nothing was spent. Add --max-credits to go ahead.")
        return
    if need > a.max_credits:
        sys.exit(f"stopped: that is more than --max-credits {a.max_credits}")
    key = os.environ.get("TRIPO_API_KEY", "")
    if any(x.next() != "finish" for x in todo):
        if not key.startswith("tsk_"):
            sys.exit("TRIPO_API_KEY must be the Tripo secret key (starts with tsk_)")
        bal, _ = balance(key)
        if bal < need:
            sys.exit(f"not enough credits: {bal:.0f} left, {need} needed")
    failed = False
    for x in todo:
        try:
            while not (n := x.next()).startswith("approve") and n != "done":
                x.step(n, key, a.resubmit)
                print(f"{x.id}: {n} finished", flush=True)
            print(f"{x.id}: next {x.next()}" + (f"  look in {x.dir}" if n != "done" else f"  {x.out / 'model.glb'}"))
        except Exception as e:  # noqa: BLE001  one bad asset must not stop the others
            failed = True
            print(f"{x.id}: STOPPED {e}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
