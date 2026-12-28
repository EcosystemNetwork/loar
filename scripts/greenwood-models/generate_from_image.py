"""Drawing -> textured GLB with Tripo v3 image-to-model. One paid task for each picture (about 30-40 credits).

  TRIPO_API_KEY=... python3 generate_from_image.py <out_dir> <picture.png> [more.png ...]

Writes <out_dir>/<name>/model.glb, preview and meta.json. The task id is saved before waiting, so running it
again after an interruption picks the same task up and does not pay twice.
"""
import json, os, sys, time, urllib.request, uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from generate import BASE, api, balance, download

SETTINGS = {"model": "v3.1-20260211", "texture": True, "pbr": True, "texture_version": "v3.5-20260815", "texture_quality": "detailed",
            "geometry_quality": "standard", "face_limit": 30000, "delight": True, "enable_image_autofix": False}


def upload(p, key):
    b = uuid.uuid4().hex
    body = (f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{p.name}"\r\nContent-Type: image/png\r\n\r\n').encode() + p.read_bytes() + f"\r\n--{b}--\r\n".encode()
    r = urllib.request.Request(BASE + "/files", data=body, method="POST", headers={"Authorization": f"Bearer {key}", "Content-Type": f"multipart/form-data; boundary={b}"})
    with urllib.request.urlopen(r, timeout=300) as f:
        return json.load(f)["data"]["file_token"]


def make(p, out, key):
    d = out / p.stem; d.mkdir(parents=True, exist_ok=True); sf = d / "task.json"
    if (d / "model.glb").exists():
        return f"{p.stem}: already there"
    if not sf.exists():
        t = api("POST", "/generation/image-to-model", key, {"input": upload(p, key), **SETTINGS}, tries=1)["data"]["task_id"]
        sf.write_text(json.dumps({"task_id": t}))
    t = json.loads(sf.read_text())["task_id"]; end = time.time() + 1200
    while (task := api("GET", f"/tasks/{t}", key)["data"]).get("status") != "success":
        if task.get("status") in ("failed", "cancelled", "banned", "expired") or time.time() > end:
            return f"{p.stem}: FAILED {task.get('status')} {task.get('error_code')} {task.get('error_message')} (task {t})"
        time.sleep(4)
    o = task["output"]; url = o.get("model_url") or (o.get("model_urls") or [None])[0] or o.get("pbr_model")
    download(url, d / "model.glb")
    if o.get("rendered_image_url"):
        download(o["rendered_image_url"], d / ("preview" + (Path(o["rendered_image_url"].split("?")[0]).suffix or ".webp")))
    (d / "meta.json").write_text(json.dumps({"task_id": t, "source_image": p.name, "settings": SETTINGS, "credits": task.get("consumed_credit") or task.get("credits_consumed")}, indent=1))
    return f"{p.stem}: ok"


if __name__ == "__main__":
    key = os.environ["TRIPO_API_KEY"]; out = Path(sys.argv[1]); pics = [Path(a) for a in sys.argv[2:]]; before = balance(key)[0]
    with ThreadPoolExecutor(4) as ex:
        for r in ex.map(lambda p: make(p, out, key), pics): print(r, flush=True)
    print("credits used:", before - balance(key)[0])
