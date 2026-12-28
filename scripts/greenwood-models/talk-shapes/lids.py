# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["mediapipe==1.5.0", "pillow"]
# ///
"""Eyelid and eyebrow outlines from <qa_dir>/face.png, written to <qa_dir>/lids.json in metres (x, z)."""
import json, sys
from pathlib import Path
import mediapipe as mp, numpy as np
from mediapipe.tasks.python import BaseOptions, vision
from PIL import Image, ImageDraw, ImageEnhance
RING = {"a": ([33,246,161,160,159,158,157,173,133], [33,7,163,144,145,153,154,155,133]),
        "b": ([362,398,384,385,386,387,388,466,263], [362,382,381,380,374,373,390,249,263])}
lm = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(base_options=BaseOptions(
    model_asset_path=str(Path.home()/".cache/loar/face_landmarker.task")), min_face_detection_confidence=.2, min_face_presence_confidence=.2))
d = Path(sys.argv[1]); im = Image.open(d/"face.png").convert("RGB"); v = json.loads((d/"view.json").read_text()); seen = []
for g in (1.0, 1.5, 2.2):
    r = lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.array(ImageEnhance.Brightness(im).enhance(g)).copy()))
    if r.face_landmarks: seen.append([(q.x, q.y) for q in r.face_landmarks[0]])
p = np.median(np.array(seen), 0); out = {}; big = ImageEnhance.Brightness(im).enhance(1.8); dr = ImageDraw.Draw(big)
for k, (u, l) in RING.items():
    out[k] = {n: sorted([[float(v["x"]+(p[i,0]-.5)*v["scale"]), float(v["z"]-(p[i,1]-.5)*v["scale"])] for i in ids]) for n, ids in (("up", u), ("low", l))}
    for ids, c in ((u, "cyan"), (l, "yellow")): dr.line([tuple(p[i]*im.width) for i in ids], fill=c)
BROW = {"a": ([70,63,105,66,107], [46,53,52,65,55]), "b": ([336,296,334,293,300], [285,295,282,283,276])}
for k, (u, l) in BROW.items():
    out[k]["brow"] = sorted([[float(v["x"]+((p[i,0]+p[j,0])/2-.5)*v["scale"]), float(v["z"]-((p[i,1]+p[j,1])/2-.5)*v["scale"])] for i, j in zip(u, l)])
    dr.line([tuple((p[i]+p[j])/2*im.width) for i, j in zip(u, l)], fill="lime")
(d/"lids.json").write_text(json.dumps(out)); big.crop((220,310,520,430)).resize((1200,480)).save(d/"lids.png"); print(len(seen), "views agree; spread", np.ptp(np.array(seen),0).max()*768, "px")
