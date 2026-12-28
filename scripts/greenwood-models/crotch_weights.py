"""Smooth leg weights at the crotch, so trousers bend there instead of webbing between the thighs.

dress.py gives each trouser leg its own leg's bones, which leaves one row of triangles between "all left"
and "all right": every pose tore that row open. Here the weights within RADIUS of the crotch (measured over
the surface) are thrown away and solved again as the smoothest blend that meets the untouched weights around it.

Solver: robust-weight-transfer 1.2.0 (GPL-3, not shipped with this repo), "Robust Skin Weights Transfer via
Weight Inpainting". Unzip its release and set RWT_DIR to the robust_weight_transfer folder.
"""
import heapq, os, sys
import numpy as np

RADIUS = 0.16  # x height of the bones; smaller leaves a tight fold in thick thighs, larger softens the hips
LIMIT_SPREAD = 5


def solver():
    d = os.environ.get("RWT_DIR", "")
    if not os.path.exists(os.path.join(d, "weighttransfer.py")):
        sys.exit("set RWT_DIR to the robust_weight_transfer folder (see GAMEPREP.md, Dressed characters)")
    sys.path.insert(0, d)
    import weighttransfer as T
    if not T.available():
        sys.exit(f"robust-weight-transfer: {T.load_error}")
    return T


def read(o, bones):
    W = np.zeros((len(o.data.vertices), len(bones)), np.float32)
    col = {g.index: bones.index(g.name) for g in o.vertex_groups if g.name in bones}
    for v in o.data.vertices:
        for g in v.groups:
            if g.group in col:
                W[v.index, col[g.group]] += g.weight
    return W / np.maximum(W.sum(1, keepdims=True), 1e-9)


def write(o, W, bones, rows):
    for i in rows:
        i = int(i)
        for g in [g.group for g in o.data.vertices[i].groups]:
            o.vertex_groups[g].remove([i])
        for b in np.nonzero(W[i] > 1e-4)[0]:
            n = bones[b]
            (o.vertex_groups.get(n) or o.vertex_groups.new(name=n)).add([i], float(W[i, b]), "REPLACE")


def limit4(T, W, E):
    W = np.where(W > 1e-4, W, 0).astype(np.float32)
    W = W * (1 - T.limit_mask(W, E, LIMIT_SPREAD, 4))
    return W / np.maximum(W.sum(1, keepdims=True), 1e-9)


def edges(o):
    return np.array([e.vertices[:] for e in o.data.edges], np.int32)


def relax(trousers, over, arm):
    """trousers: welded, in world space. over: garments whose hem copies the trousers' weights."""
    T = solver(); bones = [b.name for b in arm.data.bones]; me = trousers.data; me.calc_loop_triangles()
    V = np.array([v.co[:] for v in me.vertices]); E = edges(trousers)
    F = np.array([t.vertices[:] for t in me.loop_triangles], np.int32); W = read(trousers, bones)
    head = lambda n: np.array((arm.matrix_world @ arm.data.bones[n].head_local)[:])
    H = 1.12 * max(head(n)[2] for n in bones); L, R = head("L_Thigh"), head("R_Thigh")
    ax = int(np.argmax(np.abs((L - R)[:2]))); side = V[:, ax] - (L[ax] + R[ax]) / 2
    cross = E[side[E[:, 0]] * side[E[:, 1]] <= 0]; z = V[cross].mean(1)[:, 2]
    seed = np.unique(cross[z < z.min() + 0.02 * H])

    length = np.linalg.norm(V[E[:, 0]] - V[E[:, 1]], axis=1); near = [[] for _ in V]
    for (a, b), d in zip(E.tolist(), length.tolist()):
        near[a].append((b, d)); near[b].append((a, d))
    D = np.full(len(V), np.inf); D[seed] = 0; heap = [(0.0, int(s)) for s in seed]; reach = RADIUS * H
    while heap:
        d, a = heapq.heappop(heap)
        if d > D[a] or d > reach:
            continue
        for b, l in near[a]:
            if d + l < D[b]:
                D[b] = d + l; heapq.heappush(heap, (d + l, b))
    free = D < reach
    X = np.clip(T.inpaint(V.astype(np.float32), F, W, (~free).astype(np.uint8), False), 0, None)
    # near the crotch the twist bones only use up the four bones a vertex may have: the thigh takes their share
    f = np.where(free, 1 - np.minimum(D, reach) / reach, 0); f = np.minimum(1, 2 * f * f * (3 - 2 * f))
    for s in "LR":
        t = bones.index(f"{s}_Thigh")
        for k in ("ThighTwist01", "ThighTwist02"):
            i = bones.index(f"{s}_{k}"); m = X[:, i] * f; X[:, t] += m; X[:, i] -= m
    X = limit4(T, X / X.sum(1, keepdims=True), E)
    rows = np.nonzero(np.abs(X - W).max(1) > 1e-3)[0]; write(trousers, X, bones, rows)
    print("CROTCH", trousers.name, "solved", int(free.sum()), "changed", len(rows))

    # a hem that moved with the old trouser weights has to move with the new ones; Cloth_ bones stay as they are
    from mathutils.kdtree import KDTree
    kd = KDTree(len(V)); [kd.insert(p, i) for i, p in enumerate(V)]; kd.balance()
    cloth = np.array([b.startswith(("Cloth_", "Gear_")) for b in bones])
    for o in over:
        A = read(o, bones); B = A.copy(); hit = []
        for v in o.data.vertices:
            _, i, d = kd.find(v.co)
            if not free[i] or d > 0.04 * H:
                continue
            body = 1 - A[v.index, cloth].sum()
            same = 1 - 0.5 * np.abs(A[v.index] / max(body, 1e-6) - W[i])[~cloth].sum()  # 1 = copied from the trousers
            if body < 0.02 or same < 0.3:
                continue
            t = min(1.0, (same - 0.3) / 0.4)
            B[v.index, ~cloth] = np.clip(A[v.index] + t * body * (X[i] - W[i]), 0, None)[~cloth]; hit.append(v.index)
        if hit:
            B[hit, :] = np.where(cloth, A[hit], B[hit] / np.maximum(B[hit][:, ~cloth].sum(1, keepdims=True), 1e-9) * (1 - A[hit][:, cloth].sum(1, keepdims=True)))
            C = limit4(T, B, edges(o))
            keep = [i for i in hit if not A[i, cloth].any() or (np.abs(C[i, cloth] - A[i, cloth]) < 1e-3).all()]
            write(o, C, bones, keep); print("CROTCH", o.name, "follows", len(keep), "of", len(hit))
