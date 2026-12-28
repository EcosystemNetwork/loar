"""Free one-off moves from the CMU motion capture library, ready for motion_gen.py. No GPU, no account, no cost.

  python3 mocap_moves.py <out_dir> [move,move]      downloads the takes it needs, writes <out_dir>/<move>.npz

Each BVH file starts with a T-pose frame, so "rotation measured from the T-pose" (what motion_gen.py wants) is
simply this frame's world rotation times the inverse of the first frame's. The move is cut out, resampled to
30 fps, turned to face forward at its start, and each foot is labelled down or up from its height and speed.
Data: mocap.cs.cmu.edu, BVH conversion by cgspeed.com. Free for commercial use in products; do not resell the
motion files on their own.
"""
import sys, urllib.request
from pathlib import Path
import numpy as np

URL = "https://raw.githubusercontent.com/una-dinosauria/cmu-mocap/HEAD/data/{s:03d}/{f}.bvh"
FPS = 30
MOVES = {  # name: (CMU take, first second, last second or None)
    "sword": ("02_07", 0, 4.6), "punch": ("02_05", 0.2, 3.8), "kick": ("86_03", 33.9, 36.3), "bow": ("79_86", 0.9, 4.7),
    "talk": ("18_08", 9.4, 14), "argue": ("18_10", 0.6, 5.6), "drink": ("13_09", 0, 4.2), "sit": ("75_19", 0.2, 2.7),
}
SOMA30 = ("Hips Spine1 Spine2 Chest Neck1 Neck2 Head Jaw LeftEye RightEye LeftShoulder LeftArm LeftForeArm LeftHand LeftHandThumbEnd "
          "LeftHandMiddleEnd RightShoulder RightArm RightForeArm RightHand RightHandThumbEnd RightHandMiddleEnd LeftLeg LeftShin LeftFoot "
          "LeftToeBase RightLeg RightShin RightFoot RightToeBase").split()
CMU = {"Hips": "Hips", "Spine1": "LowerBack", "Spine2": "Spine", "Chest": "Spine1", "Neck1": "Neck", "Neck2": "Neck1"}
for j in SOMA30:  # joints CMU lacks take the nearest one: motion_gen.py does not read them
    side = next((s for s in ("Left", "Right") if j.startswith(s)), "")
    CMU.setdefault(j, {"Leg": f"{side}UpLeg", "Shin": f"{side}Leg"}.get(j[len(side):], "Head" if j in ("Jaw", "LeftEye", "RightEye") else f"{side}Hand" if "Hand" in j else j))


def axis(name, deg):
    c, s = np.cos(np.radians(deg)), np.sin(np.radians(deg)); o, z = np.ones_like(c), np.zeros_like(c)
    m = {"X": [[o, z, z], [z, c, -s], [z, s, c]], "Y": [[c, z, s], [z, o, z], [-s, z, c]], "Z": [[c, -s, z], [s, c, z], [z, z, o]]}[name[0]]
    return np.moveaxis(np.array(m), -1, 0)


def between(a, b):
    """Shortest rotation that turns direction a into direction b."""
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b); v = np.cross(a, b); K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K / (1 + a @ b)


def read_bvh(path):
    """World rotations (T, J, 3, 3), positions (T, J, 3), joint names, frame time."""
    head, tail = path.read_text().split("MOTION"); joints, stack = [], []
    for w in (l.split() for l in head.splitlines()):
        if not w: continue
        if w[0] in ("ROOT", "JOINT"): joints.append({"name": w[1], "parent": stack[-1] if stack else -1}); cur = len(joints) - 1
        elif w[0] == "End": cur = None
        elif w[0] == "{": stack.append(cur)
        elif w[0] == "}": stack.pop()
        elif w[0] == "OFFSET" and stack[-1] is not None: joints[stack[-1]]["offset"] = np.array(w[1:4], float)
        elif w[0] == "CHANNELS": joints[stack[-1]]["ch"] = w[2:]
    rows = tail.strip().splitlines(); dt = float(rows[1].split(":")[1]); M = np.array([r.split() for r in rows[2:] if r.strip()], float)
    R, P, k = [], [], 0
    for j in joints:
        rot, off = np.eye(3)[None], np.tile(j["offset"], (len(M), 1))
        for c in j["ch"]:
            if c.endswith("rotation"): rot = rot @ axis(c, M[:, k])
            else: off[:, "XYZ".index(c[0])] = M[:, k]
            k += 1
        p = j["parent"]
        R.append(rot if p < 0 else R[p] @ rot); P.append(off if p < 0 else P[p] + np.einsum("tij,tj->ti", R[p], off))
    return np.stack(R, 1), np.stack(P, 1), [j["name"] for j in joints], dt


def move(path, t0, t1):
    R, P, names, dt = read_bvh(path); step = round(1 / dt / FPS); assert abs(step * dt * FPS - 1) < 0.02, f"{path.name}: {1 / dt:.0f} fps"
    R, tpose = R @ np.swapaxes(R[:1], -1, -2), P[0]  # frame 0 is the T-pose
    i = [names.index(CMU[j]) for j in SOMA30]; a = 1 + round(t0 / dt); b = len(R) if t1 is None else min(len(R), 1 + round(t1 / dt))
    R, P = R[a:b:step, i], P[a:b:step, i]
    for s, x in (("Left", 1), ("Right", -1)):  # the T-pose in these files is not exactly level and straight
        for u, v, d in (("Arm", "ForeArm", (x, 0, 0)), ("ForeArm", "Hand", (x, 0, 0)), ("Leg", "Shin", (0, -1, 0)), ("Shin", "Foot", (0, -1, 0))):
            u, v = SOMA30.index(s + u), SOMA30.index(s + v); R[:, u] = R[:, u] @ between(np.array(d, float), tpose[i[v]] - tpose[i[u]])
    f = R[0, 0] @ [0, 0, 1]; y = axis("Y", np.array([-np.degrees(np.arctan2(f[0], f[2]))]))[0]; R, P = y @ R, P @ y.T
    # some actors' T-poses have the head bowed, which reads as a raised chin all through the clip: level it, half in the neck
    h, n = SOMA30.index("Head"), SOMA30.index("Neck1"); up = np.degrees(np.arcsin(np.median(R[:, h, 1, 2])))
    if up > 5: R[:, h] = R[:, h] @ axis("X", np.array([up]))[0]; R[:, n] = R[:, n] @ axis("X", np.array([up / 2]))[0]
    leg = sum(np.linalg.norm(tpose[i[SOMA30.index(u)]] - tpose[i[SOMA30.index(v)]]) for u, v in (("LeftLeg", "LeftShin"), ("LeftShin", "LeftFoot")))
    con = []
    for j in ("LeftFoot", "LeftToeBase", "RightFoot", "RightToeBase"):
        q = P[:, SOMA30.index(j)] / leg; v = np.linalg.norm(np.gradient(q, axis=0), axis=1) * FPS
        c = (q[:, 1] < np.percentile(q[:, 1], 10) + 0.06) & (v < 0.2)
        c = np.array([c[max(0, t - 2):t + 3].mean() > 0.5 for t in range(len(c))]); con.append(c)  # no flicker
    return dict(posed_joints=P.astype("f4"), global_rot_mats=R.astype("f4"), foot_contacts=np.stack(con, 1).astype("f4"))


if __name__ == "__main__":
    out = Path(sys.argv[1]); want = sys.argv[2].split(",") if len(sys.argv) > 2 else list(MOVES); (out / "cmu").mkdir(parents=True, exist_ok=True)
    for n in want:
        f, t0, t1 = MOVES[n]; p = out / "cmu" / f"{f}.bvh"
        if not p.exists():
            with urllib.request.urlopen(URL.format(s=int(f.split("_")[0]), f=f), timeout=120) as r: p.write_bytes(r.read())
        d = move(p, t0, t1); np.savez_compressed(out / f"{n}.npz", **d)
        R = d["global_rot_mats"]; turn = np.degrees(np.arccos(np.clip((np.einsum("tjab,tjab->tj", R[1:], R[:-1]) - 1) / 2, -1, 1)))
        if turn.max() > 60: t, j = np.unravel_index(turn.argmax(), turn.shape); print(f"  WARNING {n}: {SOMA30[j]} turns {turn.max():.0f} degrees at {t / FPS:.1f} s, a bad marker: choose another take")
        print(f"{n}: CMU {f}, {len(d['posed_joints']) / FPS:.1f} s, feet down {d['foot_contacts'].mean():.0%}")
