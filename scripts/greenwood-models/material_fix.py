"""Fix Tripo's metal and roughness maps, which often mark cloth, leather and wood as metal.

  python3 material_fix.py cloth|mixed|mask model.glb [model.glb ...]

cloth: nothing is metal. mixed: only grey (unsaturated) areas that Tripo also marked as metal stay metal.
mask: metal exactly where pipeline/<id>/metal-mask.png is white (texture layout). With metal-colour.json next to it
([min green/red, r, g, b]) only yellowish pixels count, and they are multiplied by that colour (dull brass).
The untouched file is kept as pipeline/<id>/model-before-material-fix.glb; running again starts from that copy.
"""
import io
import json
import shutil
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

from gameprep_all import GW


def fix(path, mode):
    path = Path(path).resolve()
    keep = GW / "pipeline" / path.parent.name / "model-before-material-fix.glb"
    if not keep.exists():
        keep.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, keep)
    data = keep.read_bytes()
    n = struct.unpack_from("<I", data, 12)[0]
    g = json.loads(data[20:20 + n])
    blob = data[20 + n + 8:]
    views = [blob[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]] for v in g["bufferViews"]]
    done = {}
    for m in g["materials"]:
        m["doubleSided"] = True  # thin cloth is one layer: without this its inside is invisible
        pbr = m.get("pbrMetallicRoughness", {})
        if "metallicRoughnessTexture" not in pbr:
            pbr["metallicFactor"] = 0
            continue
        src = lambda t: g["textures"][t["index"]].get("source", g["textures"][t["index"]].get(
            "extensions", {}).get("EXT_texture_webp", {}).get("source"))
        i = src(pbr["metallicRoughnessTexture"])
        if i in done:
            continue
        img = g["images"][i]
        mr = np.asarray(Image.open(io.BytesIO(views[img["bufferView"]])).convert("RGB")).astype(float) / 255
        base = Image.open(io.BytesIO(views[g["images"][src(pbr["baseColorTexture"])]["bufferView"]])).convert("RGB")
        c = np.asarray(base.resize((mr.shape[1], mr.shape[0]), Image.LANCZOS)).astype(float)
        rough, metal = mr[..., 1], mr[..., 2]
        new = np.zeros_like(metal)
        if mode == "mixed":
            grey = (c.max(2) - c.min(2)) < 0.24 * np.maximum(c.max(2), 40)
            im = Image.fromarray((255 * (grey & (metal > .4))).astype("uint8")).filter(ImageFilter.MedianFilter(5))
            new = np.asarray(im.filter(ImageFilter.GaussianBlur(1))).astype(float) / 255
        if mode == "mask":
            new = np.asarray(Image.open(keep.parent / "metal-mask.png").resize(mr.shape[1::-1])).astype(float) / 255
            tint = keep.parent / "metal-colour.json"
            if tint.exists():
                ratio, *rgb = json.loads(tint.read_text())
                yellow = Image.fromarray((255 * (c[..., 1] > ratio * c[..., 0])).astype("uint8"))
                new = new * np.asarray(yellow.filter(ImageFilter.MedianFilter(5))) / 255
                w = np.asarray(Image.fromarray((new * 255).astype("uint8")).resize(base.size))[..., None] / 255
                b = np.asarray(base).astype(float)
                out = io.BytesIO()
                Image.fromarray((b * (1 - w + w * np.array(rgb))).clip(0, 255).astype("uint8")).save(out, "PNG")
                bi = g["images"][src(pbr["baseColorTexture"])]
                views[bi["bufferView"]], bi["mimeType"] = out.getvalue(), "image/png"
        rough = (1 - new) * np.clip(rough, .65, 1) + new * np.clip(rough, .32, .6)
        out = io.BytesIO()
        Image.fromarray((np.dstack([np.ones_like(new), rough, new]) * 255).round().astype("uint8")).save(out, "PNG")
        views[img["bufferView"]] = out.getvalue()
        img["mimeType"] = "image/png"
        done[i] = (metal.mean(), new.mean())
    body = b""
    for v, d in zip(g["bufferViews"], views):
        v["byteOffset"], v["byteLength"] = len(body), len(d)
        body += d + b"\0" * (-len(d) % 4)
    g["buffers"][0]["byteLength"] = len(body)
    j = json.dumps(g, separators=(",", ":")).encode()
    j += b" " * (-len(j) % 4)
    tmp = path.with_suffix(".tmp")
    tmp.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(j) + len(body)) + struct.pack("<I4s", len(j), b"JSON") + j
                    + struct.pack("<I4s", len(body), b"BIN\0") + body)
    tmp.replace(path)
    print(path.parent.name, mode, " ".join(f"metal {a:.0%} -> {b:.0%}" for a, b in done.values()) or "no metal map")


if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] not in ("cloth", "mixed", "mask"):
        sys.exit(__doc__)
    for f in sys.argv[2:]:
        fix(f, sys.argv[1])
