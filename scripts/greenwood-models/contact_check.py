"""Floor contact of exported clips, measured on the skinned mesh.

  blender -b --factory-startup --python contact_check.py -- <model.glb> <anims.glb>

Prints per clip: how far the lowest sole point is from the floor (mm, worst below and worst above; a run is
allowed to leave the floor), the sliding of the sole points that touch the floor (mm per frame, median and
worst frame), the gap where the loop closes, and the largest turn of any bone in one frame (jitter)."""
import bpy, sys, json, numpy as np
model, anims = sys.argv[-2:]
bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.fps = 30
bpy.ops.import_scene.gltf(filepath=model); arm = next(o for o in sc.objects if o.type == "ARMATURE")
ms = [o for o in sc.objects if o.type == "MESH" and o.find_armature() == arm]
had = set(sc.objects); bpy.ops.import_scene.gltf(filepath=anims); new = [o for o in sc.objects if o not in had]
info = json.loads(next(o for o in new if o.type == "ARMATURE")["greenwood_clips"])
acts = {a.name: a for a in bpy.data.actions if a.name in info}
for o in new: bpy.data.objects.remove(o)
names = [b.name for b in arm.data.bones]; ri = np.array([np.array((arm.matrix_world @ b.matrix_local).inverted()) for b in arm.data.bones])
P, I, WT = [], [], []
for o in ms:
    gi = {g.index: names.index(g.name) for g in o.vertex_groups if g.name in names}
    for v in o.data.vertices:
        g = [(x.weight, gi[x.group]) for x in v.groups if x.group in gi and x.weight > 0][:4]
        if sum(w for w, i in g if "Foot" in names[i] or "Toe" in names[i]) < 0.9: continue
        g += [(0, 0)] * (4 - len(g)); P.append([*(o.matrix_world @ v.co), 1]); I.append([i for _, i in g]); WT.append([w for w, _ in g])
P, I, WT = map(np.array, (P, I, WT)); WT = WT / WT.sum(1, keepdims=True); left = np.array(["L_" in names[i[0]] for i in I]); bad = False
for n, a in sorted(acts.items()):
    arm.animation_data_create(); arm.animation_data.action = a
    if a.slots: arm.animation_data.action_slot = a.slots[0]
    N = round(info[n]["seconds"] * 30); back = np.array([0, info[n]["speed_mps"] / 30]); S, Q = [], []
    for k in range(N + 1):
        sc.frame_set(k); bpy.context.view_layer.update()
        m = np.array([np.array(arm.matrix_world @ arm.pose.bones[b].matrix) for b in names]); Q.append(m[:, :3, :3].copy())
        S.append(np.einsum("ij,ijk->ik", WT, np.einsum("ijkl,il->ijk", (m @ ri)[I], P)[:, :, :3]))
    S, Q = np.array(S), np.array(Q); low = S[:, :, 2].min(1) * 1000; sl = []
    for k in range(N):
        for f in (left, ~left):
            t = f & (S[k, :, 2] < 0.004) & (S[k + 1, :, 2] < 0.004)
            if t.sum() >= 5: sl.append(np.linalg.norm(np.median(S[k + 1, t, :2] - S[k, t, :2], 0) - back) * 1000)
    loc = np.clip((np.einsum("kbij,kbij->kb", Q[1:], Q[:-1]) - 1) / 2, -1, 1); ang = np.degrees(np.arccos(loc)); kk, bb = np.unravel_index(ang.argmax(), ang.shape); step = ang.max()
    r = {"below_mm": round(-low.min(), 1), "above_mm": round(low.max(), 1), "slide_median": round(float(np.median(sl)), 1) if sl else None, "slide_max": round(max(sl), 1) if sl else None,
         "loop_mm": round(float(np.abs(S[0] - S[N]).max()) * 1000, 2), "max_turn_deg": round(float(step), 1), "at": f"{names[bb]} frame {kk}"}
    print("CONTACT", n, json.dumps(r))
