"""film.py -- <old|new|act> <glb> <anims.glb> <qa> <wav> <cues.json> <outdir> <part> <parts> [mood]
old: loudness only. new: speech shapes. act: speech shapes, brows, mood, blinks and head from act.py."""
import bpy, sys, json, os, wave, math
import numpy as np
from mathutils import Vector
kind, glb, anims, qa, wav, cues, out, part, parts, *mood = sys.argv[sys.argv.index("--") + 1:]; part, parts = int(part), int(parts)
os.makedirs(out, exist_ok=True); sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from shapes import SHAPES
from stage import light, cam
FPS = 24
w = wave.open(wav); sr = w.getframerate(); a = np.frombuffer(w.readframes(w.getnframes()), np.int16) / 32768; dur = len(a) / sr; n = int(dur * FPS) + 1
def rms(t, k=1024):
    i = int(t * sr); s = a[max(0, i - k):i]; return float(np.sqrt((s ** 2).mean())) if len(s) else 0.0
A = None
if kind == "act":
    from act import act as perform
    W, A, info = perform(wav, cues, mood[0], FPS); n = len(W)
elif kind == "old":  # exactly what loar-npc.js does, at 60 frames a second
    s, tr = 0.0, []
    for i in range(int(dur * 60) + 10): s += (min(1, rms(i / 60) * 5) - s) * .4; tr.append(s)
    W = [{"jawOpen": tr[int(f / FPS * 60)]} for f in range(n)]
else:
    C = json.load(open(cues))["mouthCues"]; names = sorted({m for v in SHAPES.values() for m in v}); step = 1 / 240; LEAD, WIDE = .03, .085
    T = np.arange(-.3, dur + .3, step); raw = np.zeros((len(T), len(names)))
    peak = np.percentile([rms(t) for t in np.arange(0, dur, .02)], 90)
    for c in C:
        v = SHAPES[c["value"]]; m = (T >= c["start"] - LEAD) & (T < c["end"] - LEAD)
        loud = .75 + .35 * min(1, rms((c["start"] + c["end"]) / 2 + .02, 2048) / peak)
        for j, k in enumerate(names): raw[m, j] = v.get(k, 0) * (loud if k == "jawOpen" else 1)
    ker = np.hanning(int(WIDE / step)); ker /= ker.sum(); sm = np.stack([np.convolve(raw[:, j], ker, "same") for j in range(len(names))], 1)
    W = []
    for f in range(n):
        t = f / FPS; d = {k: float(np.interp(t, T, sm[:, j])) for j, k in enumerate(names)}
        b = max((max(0, 1 - abs(t - x) / .085) for x in (1.05, 3.95, 5.05, 7.4) if x < dur - .2), default=0); d["eyeBlinkLeft"] = d["eyeBlinkRight"] = min(1, b * 1.4)
        W.append(d)
bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=glb)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE"); o = next(o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() == arm)
had = set(bpy.data.objects); bpy.ops.import_scene.gltf(filepath=anims); act = next(x for x in bpy.data.actions if "talk" in x.name)
for x in set(bpy.data.objects) - had: x.hide_render = True
arm.animation_data_create(); arm.animation_data.action = act
if act.slots: arm.animation_data.action_slot = act.slots[0]
if A:  # the voice moves the head, not the clip
    bag = act.layers[0].strips[0].channelbag(arm.animation_data.action_slot)
    for c in [c for c in bag.fcurves if '"Head"' in c.data_path or '"NeckTwist01"' in c.data_path]: bag.fcurves.remove(c)
from mathutils import Quaternion
def turn(name, a, share):
    pb = arm.pose.bones[name]; R = pb.bone.matrix_local.to_quaternion(); r = [math.radians(q * share) for q in a]
    Q = Quaternion((0, 0, 1), r[1]) @ Quaternion((0, 1, 0), r[2]) @ Quaternion((1, 0, 0), r[0])
    pb.rotation_mode = "QUATERNION"; pb.rotation_quaternion = R.inverted() @ Q @ R
K = o.data.shape_keys.key_blocks; F = json.load(open(f"{qa}/face.json")); L = F["line"]; sc = bpy.context.scene; fps0 = sc.render.fps
light(); cam(Vector(((L[0][0] + L[-1][0]) / 2, 0, L[5][1] + .035)), .30, 12); sc.render.resolution_x, sc.render.resolution_y = 640, 640
missing = {k for w_ in W for k in w_} - {k.name for k in K}; assert not missing, f'no morph for {missing}'
s0, s1 = act.frame_range
for f in range(part, n, parts):
    if os.path.exists(f"{out}/{f:04d}.png"): continue
    t = f / FPS; x = s0 + (t * fps0) % (s1 - s0); sc.frame_set(int(x), subframe=x % 1)
    if A: turn("NeckTwist01", A[f], .35); turn("Head", A[f], .65)
    for k in K[1:]: k.value = W[f].get(k.name, 0)
    sc.render.filepath = f"{out}/{f:04d}.png"; bpy.ops.render.render(write_still=True)
print("FILM", kind, n, "fps0", fps0, "act", act.name, s0, s1)
