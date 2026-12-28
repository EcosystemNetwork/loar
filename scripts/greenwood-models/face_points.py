# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["mediapipe==1.5.0", "pillow"]
# ///
"""Find the mouth in front renders of heads (made by talk.py render). Runs locally; nothing is uploaded.

  uv run face_points.py <qa_dir> [<qa_dir> ...]

Reads <qa_dir>/face.png and view.json, writes <qa_dir>/face.json with points in metres (x, z).
If a face is found wrongly, correct face.json by hand and add "manual": true: it is then left alone.
"""
import hashlib, json, os, sys, urllib.request
from pathlib import Path
import mediapipe as mp, numpy as np
from mediapipe.tasks.python import BaseOptions, vision
from PIL import Image, ImageEnhance

URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
SHA = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"
MODEL = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "loar" / "face_landmarker.task"
UPPER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308]  # inner lip edge, corner to corner
LOWER = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308]


def model():
    if not MODEL.exists() or hashlib.sha256(MODEL.read_bytes()).hexdigest() != SHA:
        data = urllib.request.urlopen(URL, timeout=60).read()
        assert hashlib.sha256(data).hexdigest() == SHA, "face model download does not match its checksum"
        MODEL.parent.mkdir(parents=True, exist_ok=True); MODEL.write_bytes(data)
    return str(MODEL)


def find(lm, im, view):
    """The same face at three brightness levels must give the same mouth; else it is a guess."""
    seen = []
    for gain in (1.0, 1.5, 2.2):
        r = lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.array(ImageEnhance.Brightness(im).enhance(gain)).copy()))
        if r.face_landmarks:
            p = np.array([(q.x, q.y) for q in r.face_landmarks[0]])
            seen.append(np.c_[view["x"] + (p[:, 0] - .5) * view["scale"], view["z"] - (p[:, 1] - .5) * view["scale"]])
    if len(seen) < 2:
        return {"error": f"face found in only {len(seen)} of 3 renders"}
    p = np.median(seen, 0)
    line = (p[UPPER] + p[LOWER]) / 2
    line = line[np.argsort(line[:, 0])]
    width = line[-1, 0] - line[0, 0]
    spread = max(np.abs(s[UPPER + LOWER] - p[UPPER + LOWER]).max() for s in seen) / width
    eyes = (p[[159, 145, 386, 374]]).mean(0); nose, chin, mouth = p[1], p[152], line[len(line) // 2]
    out = {"line": line.round(5).tolist(), "chin": chin.round(5).tolist(), "nose": nose.round(5).tolist(),
           "eyes": eyes.round(5).tolist(), "spread": round(float(spread), 3)}
    if not eyes[1] > nose[1] > mouth[1] > chin[1]:
        out["error"] = "eyes, nose, mouth and chin are not in order"
    elif spread > .2:
        out["error"] = f"mouth position is unsure ({spread:.0%} of its width)"
    return out


lm = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
    base_options=BaseOptions(model_asset_path=model()), min_face_detection_confidence=.2, min_face_presence_confidence=.2))
for d in map(Path, sys.argv[1:]):
    f = d / "face.json"
    if f.exists() and json.loads(f.read_text()).get("manual"):
        continue
    f.write_text(json.dumps(find(lm, Image.open(d / "face.png").convert("RGB"), json.loads((d / "view.json").read_text())), indent=1))
