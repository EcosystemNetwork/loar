"""Builds a Blender scene from a normalized storyboard spec. Needs `bpy`.

Conventions: metres, Z up. World facing is in degrees, counter-clockwise, with
0 = +X, 90 = +Y and 270 = -Y (towards the default camera side). Every
model is built with its front at local -Y.
"""
from __future__ import annotations

import math
import random
from math import cos, radians as rad, sin

import bpy
from mathutils import Euler, Matrix, Vector

FPS = 24
ASPECT = {"16:9": (960, 540), "9:16": (540, 960), "1:1": (720, 720), "2.39:1": (1148, 480)}
BUILD = {"average": (1.0, 1.0), "slim": (1.0, 0.85), "large": (1.06, 1.28), "child": (0.68, 0.95)}

# --------------------------------------------------------------- materials

_mats: dict = {}


def _rgb(hexcol):
    v = [int(hexcol[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in v)


def mat(color, rough=0.65, emit=0.0, metal=0.0, second=None, scale=2.0, glass=False):
    key = (color, rough, emit, metal, second, scale, glass)
    if key in _mats:
        return _mats[key]
    m = bpy.data.materials.new(f"M{len(_mats):02d}_{color.strip('#')}")
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    rgba = (*_rgb(color), 1)
    m.diffuse_color = rgba
    b.inputs["Base Color"].default_value = rgba
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        b.inputs["Emission Color"].default_value = rgba
        b.inputs["Emission Strength"].default_value = emit
    if second:  # broad noise blend so large surfaces are not flat
        geo, noise, ramp = (nt.nodes.new(f"ShaderNode{n}") for n in ("NewGeometry", "TexNoise", "ValToRGB"))
        noise.inputs["Scale"].default_value = scale
        noise.inputs["Detail"].default_value = 5
        ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[1].position = 0.38, 0.64
        ramp.color_ramp.elements[0].color, ramp.color_ramp.elements[1].color = rgba, (*_rgb(second), 1)
        nt.links.new(geo.outputs["Position"], noise.inputs["Vector"])
        nt.links.new(noise.outputs[0], ramp.inputs[0])
        nt.links.new(ramp.outputs[0], b.inputs["Base Color"])
    if glass:
        out = nt.nodes["Material Output"]
        mix, clear = nt.nodes.new("ShaderNodeMixShader"), nt.nodes.new("ShaderNodeBsdfTransparent")
        mix.inputs[0].default_value = 0.06
        nt.links.new(clear.outputs[0], mix.inputs[1])
        nt.links.new(b.outputs[0], mix.inputs[2])
        nt.links.new(mix.outputs[0], out.inputs[0])
    _mats[key] = m
    return m


# ---------------------------------------------------------------- geometry

_coll = None


def use_collection(name):
    global _coll
    _coll = bpy.data.collections.get(name)
    if not _coll:
        _coll = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(_coll)
    return _coll


def _add(name, verts, faces, material, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), smooth=False, bevel=0.0):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.materials.append(material)
    if smooth:
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    ob = bpy.data.objects.new(name, me)
    ob.location, ob.rotation_euler, ob.parent = loc, rot, parent
    _coll.objects.link(ob)
    if bevel:
        mod = ob.modifiers.new("Bevel", "BEVEL")
        mod.width, mod.segments, mod.limit_method = bevel, 2, "ANGLE"
    return ob


def empty(name, parent=None, loc=(0, 0, 0)):
    ob = bpy.data.objects.new(name, None)
    ob.empty_display_size = 0.08
    ob.location, ob.parent = loc, parent
    _coll.objects.link(ob)
    return ob


def box(name, size, loc, m, parent=None, rot=(0, 0, 0), bevel=0.0):
    """`loc` is the centre of the box's base."""
    x, y, z = size[0] / 2, size[1] / 2, size[2]
    v = [(-x, -y, 0), (x, -y, 0), (x, y, 0), (-x, y, 0), (-x, -y, z), (x, -y, z), (x, y, z), (-x, y, z)]
    f = [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    return _add(name, v, f, m, parent, loc, rot, bevel=bevel)


def lathe(name, profile, m, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), seg=20, squash=(1, 1)):
    """Surface of revolution about Z from [(radius, z), ...], closed at both ends."""
    v, f = [], []
    for r, z in profile:
        v += [(r * cos(2 * math.pi * i / seg) * squash[0], r * sin(2 * math.pi * i / seg) * squash[1], z) for i in range(seg)]
    for k in range(len(profile) - 1):
        for i in range(seg):
            j = (i + 1) % seg
            f.append((k * seg + i, k * seg + j, (k + 1) * seg + j, (k + 1) * seg + i))
    f += [tuple(reversed(range(seg))), tuple(range((len(profile) - 1) * seg, len(profile) * seg))]
    return _add(name, v, f, m, parent, loc, rot, smooth=True)


def capsule(name, r0, r1, length, m, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), squash=(1, 1)):
    """Rounded limb hanging from the origin down -Z: radius r0 at the top, r1 at the end."""
    pts = [(max(r1 * sin(a), 1e-4), -length - r1 * cos(a)) for a in (rad(d) for d in range(0, 91, 18))]
    pts += [(max(r0 * cos(a), 1e-4), r0 * sin(a)) for a in (rad(d) for d in range(0, 91, 18))]
    return lathe(name, pts, m, parent, loc, rot, squash=squash)


def ball(name, r, m, parent=None, loc=(0, 0, 0), scale=(1, 1, 1), rot=(0, 0, 0), cut=-1.0, seg=24):
    """Ellipsoid; `cut` > -1 keeps only the part above that height (in radii)."""
    lo = math.degrees(math.asin(max(-0.9999, cut)))
    pts = [(max(r * cos(rad(lo + (90 - lo) * i / 14)), 1e-4), r * sin(rad(lo + (90 - lo) * i / 14))) for i in range(15)]
    ob = lathe(name, pts, m, parent, loc, rot, seg)
    ob.scale = scale
    return ob


def ground(name, m, size=160, bumps=0.0, flat=9.0, seed=1):
    """Ground plane with optional hills that stay outside the playing area."""
    n, v, f = (72 if bumps else 1), [], []
    rnd = random.Random(seed)
    waves = [(rnd.uniform(.05, .16), rnd.uniform(.05, .16), rnd.uniform(0, 6), rnd.uniform(.4, 1)) for _ in range(5)]
    for j in range(n + 1):
        for i in range(n + 1):
            x, y = (i / n - .5) * size, (j / n - .5) * size
            fall = min(1, max(0, (math.hypot(x, y) - flat) / 25)) ** 1.5
            z = bumps * fall * abs(sum(a * sin(x * p + o) * cos(y * q + o) for p, q, o, a in waves)) if bumps else 0
            v.append((x, y, z))
    for j in range(n):
        for i in range(n):
            a = j * (n + 1) + i
            f.append((a, a + 1, a + n + 2, a + n + 1))
    return _add(name, v, f, m, smooth=True)


# -------------------------------------------------------------- characters

def _pose(torso=0, head=0, twist=0, arms=((4, 7, 10), (4, 7, 10)), legs=((0, 0), (0, 0)), sink=0.0):
    """Degrees. torso/head: lean forward. arms (left, right): forward, outward, elbow.
    legs (left, right): thigh forward, knee bend. An arm may add a 4th value: forearm turned inward."""
    return dict(torso=torso, head=head, twist=twist, arms=arms, legs=legs, sink=sink)


POSES = {
    "stand": _pose(),
    "talk": _pose(torso=3, head=2, arms=((28, 12, 72), (6, 9, 18)), legs=((3, 0), (-3, 0))),
    "walk": _pose(torso=4, arms=((-22, 6, 14), (24, 6, 26)), legs=((26, 8), (-20, 16))),
    "run": _pose(torso=16, head=-10, arms=((-48, 8, 88), (52, 8, 96)), legs=((58, 62), (-26, 62))),
    "sit": _pose(torso=-4, head=4, arms=((30, 6, 48), (30, 6, 48)), legs=((86, 86), (86, 86))),
    "drive": _pose(torso=-8, head=8, arms=((62, 1, 22), (62, 1, 22)), legs=((92, 44), (88, 40))),  # sitting in a car
    "ride": _pose(torso=-8, head=8, arms=((26, 0, 34), (26, 0, 34)), legs=((94, 62), (94, 62))),
    "crouch": _pose(torso=34, head=-24, arms=((52, 6, 42), (52, 6, 42)), legs=((104, 128), (84, 124))),
    "kneel": _pose(torso=6, head=6, arms=((14, 6, 24), (14, 6, 24)), legs=((84, 84), (0, 88))),
    "point": _pose(torso=2, arms=((4, 7, 12), (86, 6, 4)), legs=((4, 0), (-4, 0))),
    "reach": _pose(torso=12, head=-6, arms=((66, 6, 20), (70, 6, 14)), legs=((12, 6), (-10, 6))),
    "arms_up": _pose(torso=-4, head=-8, arms=((164, 14, 14), (164, 14, 14))),
    "arms_crossed": _pose(torso=-2, arms=((30, 0, 84, 66), (22, 0, 92, 66))),
    "slump": _pose(torso=16, head=30, arms=((8, 5, 8), (8, 5, 8)), legs=((3, 5), (0, 4))),
    "lie": _pose(arms=((2, 12, 6), (2, 12, 6)), legs=((0, 0), (4, 6))),
}
THIGH, SHIN, FOOT = 0.43, 0.42, 0.085


def _hip_height(p):
    return max(THIGH * cos(rad(h)) + SHIN * cos(rad(h - k)) for h, k in p["legs"]) + FOOT


class Character:
    def __init__(self, spec):
        use_collection("Characters")
        self.id, self.spec = spec["id"], spec
        self.height, girth = BUILD[spec["build"]]
        c = spec["colors"]
        skin, hair, top, bottom = mat(c["skin"], .55), mat(c["hair"], .8), mat(c["top"], .8), mat(c["bottom"], .85)
        shoe, dark = mat("#26221f", .5), mat("#15120f", .3)
        n, g = spec["id"], girth
        self.root = empty(f"{n}_root")
        self.root.scale = (self.height,) * 3
        self.hips = empty(f"{n}_hips", self.root, (0, 0, .935))
        self.spine = empty(f"{n}_spine", self.hips, (0, 0, .04))
        self.neck = empty(f"{n}_neck", self.spine, (0, 0, .50))
        self.head = empty(f"{n}_head", self.neck, (0, 0, .165))
        ball(f"{n}_pelvis", .155 * g, bottom, self.hips, (0, 0, .0), (1.06, .82, .82))
        # torso: hip line to shoulders, oval section
        lathe(f"{n}_torso", [(.10 * g, -.06), (.150 * g, -.03), (.148 * g, .10), (.165 * g, .24), (.182 * g, .36),
                             (.165 * g, .44), (.10, .49), (.055, .52)], top, self.spine, squash=(1.08, .70))
        capsule(f"{n}_neckmesh", .05, .056, .09, skin, self.neck, (0, 0, .075))
        kid = 1.22 if spec["build"] == "child" else 1.0
        self.headmesh = empty(f"{n}_face", self.head)
        self.headmesh.scale = (kid,) * 3
        h = self.headmesh
        ball(f"{n}_skull", .118, skin, h, scale=(.88, .98, 1.12))
        ball(f"{n}_nose", .019, skin, h, (0, -.119, -.012), (.8, 1.1, 1.3))
        for s in (1, -1):
            ball(f"{n}_ear", .024, skin, h, (s * .103, .005, -.005), (.5, .9, 1.3))
            ball(f"{n}_eye", .0125, dark, h, (s * .038, -.105, .018), (1, .6, 1.25))
            box(f"{n}_brow", (.034, .012, .007), (s * .038, -.111, .042), hair, h, (rad(14), 0, rad(-s * 10)))
        box(f"{n}_mouth", (.038, .008, .007), (0, -.1055, -.056), mat("#7a3f38", .6), h, (rad(-12), 0, 0), bevel=.003)
        self._hair(spec["hair"], h, hair, top, n)
        self.arms, self.legs = [], []
        for s, side in ((1, "L"), (-1, "R")):
            sh = empty(f"{n}_shoulder{side}", self.spine, (s * .185 * g, 0, .405))
            el = empty(f"{n}_elbow{side}", sh, (0, 0, -.275))
            hand = empty(f"{n}_hand{side}", el, (0, 0, -.27))
            capsule(f"{n}_upperarm{side}", .056 * g, .043 * g, .275, top, sh)
            capsule(f"{n}_forearm{side}", .043 * g, .031 * g, .235, top, el)
            ball(f"{n}_palm{side}", .043, skin, hand, (0, 0, -.03), (.62, .95, 1.35))
            hp = empty(f"{n}_thigh{side}", self.hips, (s * .088 * g, 0, 0))
            kn = empty(f"{n}_knee{side}", hp, (0, 0, -THIGH))
            an = empty(f"{n}_ankle{side}", kn, (0, 0, -SHIN))
            capsule(f"{n}_thighmesh{side}", .083 * g, .058 * g, THIGH, bottom, hp)
            capsule(f"{n}_shin{side}", .058 * g, .042 * g, SHIN - .02, bottom, kn)
            ball(f"{n}_shoe{side}", .058, shoe, an, (0, -.05, -FOOT + .036), (.86, 2.05, .75))
            self.arms.append((sh, el))
            self.legs.append((hp, kn, an))
        self.joints = [self.head, self.neck, self.hips] + [e for a in self.arms for e in a] + [e for l in self.legs for e in l]
        self.lower_legs = [o for _, kn, _ in self.legs for o in kn.children_recursive if o.type == "MESH"]
        self.parts = [o for o in self.root.children_recursive if o.type == "MESH"]

    def _hair(self, style, h, hair, cloth, n):
        sc = (.93, 1.02, 1.12)
        if style in ("short", "long", "bun"):
            ball(f"{n}_hair", .126, hair, h, (0, .010, .012), sc, (rad(-24), 0, 0), cut=.02)
        if style == "long":
            capsule(f"{n}_hairback", .098, .078, .20, hair, h, (0, .052, .0), squash=(1.05, .62))
        if style == "bun":
            ball(f"{n}_bun", .052, hair, h, (0, .10, .105))
        if style == "hat":
            ball(f"{n}_hat", .128, hair, h, (0, 0, .052), (.95, 1.04, .88), cut=.0)
            lathe(f"{n}_brim", [(.19, 0), (.19, .012)], hair, h, (0, -.012, .050))
        if style == "hood":
            ball(f"{n}_hood", .148, cloth, h, (0, .030, .0), (.94, 1.0, 1.08), (rad(-62), 0, 0), cut=-.12)

    # Animation -------------------------------------------------------------
    def key(self, frame, loc, facing, pose, phase=None, look=0.0):
        """Pose the figure and key every joint. `phase` 0..1 runs the walk/run cycle;
        `look` turns the head (degrees, counter-clockwise)."""
        p = POSES[pose]
        legs, arms = p["legs"], p["arms"]
        if phase is not None and pose in ("walk", "run"):
            a = cos(2 * math.pi * phase)
            mix = lambda u, v: tuple(x + (y - x) * (1 - a) / 2 for x, y in zip(u, v))  # noqa: E731
            legs, arms = (mix(legs[0], legs[1]), mix(legs[1], legs[0])), (mix(arms[0], arms[1]), mix(arms[1], arms[0]))
        z = _hip_height({"legs": legs})
        lying = pose == "lie"
        self.root.location = loc
        self.root.rotation_euler = (0, 0, rad(facing + 90))
        self.hips.location = (0, 0, .13 if lying else z)
        self.hips.rotation_euler = (rad(-90), 0, 0) if lying else (0, 0, 0)
        self.spine.rotation_euler = (rad(p["torso"]), 0, rad(look * .25))
        self.neck.rotation_euler = (rad(p["head"]), 0, rad(look * .75))
        for s, (sh, el), (fwd, out, bend, *turn) in zip((1, -1), self.arms, arms):
            sh.rotation_euler = Euler((rad(-fwd - p["torso"] * .5), rad(-s * out), 0), "XYZ")
            el.rotation_euler = (rad(-bend), 0, rad(-s * turn[0]) if turn else 0)
        for (hp, kn, an), (th, bend) in zip(self.legs, legs):
            hp.rotation_euler = (rad(-th), 0, 0)
            kn.rotation_euler = (rad(bend), 0, 0)
            # keep the sole near the ground, except when trailing or lying
            an.rotation_euler = (0, 0, 0) if lying else (rad(max(-35, min(35, th - bend))), 0, 0)
        self.root.keyframe_insert("location", frame=frame)
        self.root.keyframe_insert("rotation_euler", frame=frame)
        self.hips.keyframe_insert("location", frame=frame)
        for o in [self.hips, self.spine, self.neck] + [e for a in self.arms for e in a] + [e for l in self.legs for e in l]:
            o.keyframe_insert("rotation_euler", frame=frame)


# ------------------------------------------------------------------- props

SEAT_POINTS = {  # local seat positions (x, y, hip height), front at -Y
    "chair": [(0, 0, .53)], "sofa": [(0, -.05, .52), (.62, -.05, .52), (-.62, -.05, .52)],
    "bench": [(0, 0, .53), (.55, 0, .53), (-.55, 0, .53)], "bed": [(.45, -.95, .62), (-.45, -.95, .62)],
    "car": [(.38, -.02, .46), (-.38, -.02, .46), (.38, .88, .46), (-.38, .88, .46)],
}


def _tree(e, color, rnd):
    h = rnd.uniform(1.7, 2.4)
    lathe("trunk", [(.17, 0), (.11, .5), (.085, h + .8)], mat("#5d4634", .95), e, seg=10)
    second = "#3d6430"
    for _ in range(7):
        a, r = rnd.uniform(0, 6.3), rnd.uniform(.2, .85)
        ball("leaves", rnd.uniform(.65, 1.0), mat(color, .95, second=second, scale=3), e,
             (cos(a) * r, sin(a) * r, h + rnd.uniform(.5, 1.7)), (1, 1, .85), seg=14)


def _car(e, color):
    paint, dark, chrome = mat(color, .28), mat("#17181b", .6), mat("#b9bcc2", .25, metal=1)
    glass = mat("#c6d6dc", .05, glass=True)
    for s in (1, -1):  # sides leave the cabin hollow so people can sit in it
        box("side", (.08, 4.2, .52), (s * .84, 0, .34), paint, e, bevel=.03)
        for y in (-.72, .36, 1.36):
            box("pillar", (.06, .08, .72), (s * .77, y, .84), paint, e, (0, rad(-s * 8), 0))
        box("window", (.012, 2.0, .64), (s * .79, .32, .85), glass, e, (0, rad(-s * 8), 0))
        for y in (-1.32, 1.32):
            lathe("tyre", [(.20, -.10), (.33, -.09), (.33, .09), (.20, .10)], dark, e, (s * .80, y, .33), (0, rad(90), 0))
            lathe("hub", [(.17, -.112), (.17, .112)], chrome, e, (s * .80, y, .33), (0, rad(90), 0))
        box("headlight", (.30, .05, .13), (s * .60, -2.13, .60), mat("#fff3d0", .2, emit=3), e, bevel=.02)
        box("taillight", (.26, .05, .13), (s * .62, 2.12, .60), mat("#d3271f", .3, emit=1.5), e, bevel=.02)
    box("floor", (1.62, 4.1, .10), (0, 0, .28), dark, e)
    box("bonnet", (1.66, 1.28, .42), (0, -1.45, .44), paint, e, bevel=.06)
    box("boot", (1.66, .68, .42), (0, 1.75, .44), paint, e, bevel=.06)
    box("roof", (1.44, 1.90, .06), (0, .36, 1.52), paint, e, bevel=.025)
    box("windscreen", (1.42, .012, .75), (0, -.90, .84), glass, e, (rad(-24), 0, 0))
    box("rearscreen", (1.42, .012, .73), (0, 1.54, .84), glass, e, (rad(20), 0, 0))
    box("grille", (.76, .05, .15), (0, -2.12, .57), dark, e)
    for y in (-2.16, 2.16):
        box("bumper", (1.72, .12, .13), (0, y, .34), chrome, e, bevel=.03)
    for y in (.10, 1.00):
        box("seat", (1.40, .46, .10), (0, y - .10, .30), mat("#4a3b33", .8), e, bevel=.04)
        box("seatback", (1.40, .12, .52), (0, y + .20, .38), mat("#4a3b33", .8), e, (rad(-8), 0, 0), bevel=.04)
    lathe("wheel", [(.165, -.012), (.175, 0), (.165, .012)], dark, e, (.38, -.56, .84), (rad(65), 0, 0))


def _building(e, color, size, rnd, lit):
    w, d, h = size
    box("walls", (w, d, h), (0, 0, 0), mat(color, .9, second="#8d8378", scale=.6), e)
    box("cornice", (w + .3, d + .3, .28), (0, 0, h - .1), mat("#cfc6b8", .8), e)
    dark, glow = mat("#27323c", .15), mat("#ffc97a", .4, emit=2.2)
    cols = max(1, int(w // 1.9))
    for fl in range(1, max(2, int(h // 2.9))):
        for i in range(cols):
            x = (i - (cols - 1) / 2) * w / cols
            m = glow if lit and rnd.random() < .4 else dark
            box("win", (.95, .10, 1.35), (x, -d / 2, fl * 2.9 + .75), m, e)
            box("sill", (1.12, .22, .07), (x, -d / 2, fl * 2.9 + .66), mat("#cfc6b8", .8), e)
    box("shop", (w * .55, .10, 1.7), (w * .14, -d / 2, .6), glow if lit else dark, e)
    box("awning", (w * .6, .95, .08), (w * .14, -d / 2 - .42, 2.45), mat("#a5453a", .8), e, (rad(16), 0, 0))
    box("entry", (1.0, .12, 2.15), (-w * .3, -d / 2, 0), mat("#4b3527", .6), e)


def make_prop(p, lit, rnd):
    use_collection("Props")
    e = empty(f"{p['id']}_root")
    t, c, s = p["type"], p["color"], p["size"]
    wood, metal = mat("#7d5b3e", .7), mat("#4a4d52", .4, metal=.8)
    if t == "car":
        _car(e, c)
    elif t == "tree":
        _tree(e, c, rnd)
    elif t == "building":
        _building(e, c, s or (9, 7, 9), rnd, lit)
    elif t == "lamp_post":
        lathe("post", [(.12, 0), (.06, .3), (.045, 4.0)], metal, e, seg=12)
        box("arm", (.07, .9, .07), (0, -.42, 3.96), metal, e)
        box("lamp", (.22, .42, .07), (0, -.78, 3.90), mat("#ffdca0", .4, emit=30 if lit else 1), e)
        _point(e, (0, -.78, 3.7), "#ffd08a", 260 if lit else 0)
    elif t == "lamp":
        lathe("base", [(.15, 0), (.15, .03), (.018, .05), (.018, 1.40)], metal, e, seg=14)
        lathe("shade", [(.21, 1.32), (.13, 1.62)], mat("#ffe2b0", .7, emit=4), e)
        _point(e, (0, 0, 1.28), "#ffcf90", 55)
    elif t == "table":
        w, d, h = s or (1.5, .85, .74)
        box("top", (w, d, .05), (0, 0, h - .05), mat(c, .5) if p["color"] != "#8b8f98" else wood, e, bevel=.012)
        for x in (-1, 1):
            for y in (-1, 1):
                box("leg", (.06, .06, h - .05), (x * (w / 2 - .07), y * (d / 2 - .07), 0), wood, e)
    elif t == "chair":
        box("seat", (.46, .46, .05), (0, 0, .42), wood, e, bevel=.012)
        box("back", (.46, .045, .46), (0, .22, .50), wood, e, (rad(-7), 0, 0), bevel=.012)
        for x in (-.2, .2):
            for y in (-.2, .2):
                box("leg", (.045, .045, .42), (x, y, 0), wood, e)
    elif t == "sofa":
        m = mat(c, .95)
        box("base", (2.1, .88, .24), (0, 0, .08), m, e, bevel=.05)
        for x in (-.62, 0, .62):
            box("cushion", (.61, .70, .16), (x, -.07, .28), m, e, bevel=.05)
            box("backrest", (.61, .20, .50), (x, .30, .38), m, e, (rad(-9), 0, 0), bevel=.07)
        for x in (-1.0, 1.0):
            box("armrest", (.20, .90, .52), (x, 0, .08), m, e, bevel=.07)
    elif t == "bed":
        box("frame", (1.7, 2.1, .28), (0, 0, .05), wood, e, bevel=.02)
        box("mattress", (1.62, 2.02, .20), (0, 0, .32), mat("#e9e6df", .95), e, bevel=.06)
        box("blanket", (1.70, 1.35, .13), (0, -.36, .42), mat(c, .95), e, bevel=.06)
        box("headboard", (1.75, .08, 1.05), (0, 1.07, 0), wood, e, bevel=.02)
        for x in (-.4, .4):
            box("pillow", (.62, .38, .13), (x, .74, .50), mat("#f6f4ef", .95), e, bevel=.06)
    elif t == "bench":
        for y in (-.16, 0, .16):
            box("slat", (1.7, .12, .04), (0, y, .42), wood, e, bevel=.008)
        for z in (.58, .74):
            box("slat", (1.7, .035, .12), (0, .25, z), wood, e, (rad(-8), 0, 0), bevel=.008)
        for x in (-.7, .7):
            box("leg", (.06, .44, .42), (x, 0, 0), metal, e)
    elif t == "door":
        box("leaf", (.92, .06, 2.05), (0, 0, 0), mat(c, .55), e, bevel=.01)
        for x in (-.51, .51):
            box("jamb", (.10, .14, 2.15), (x, 0, 0), mat("#d8d2c6", .7), e)
        box("head", (1.12, .14, .10), (0, 0, 2.08), mat("#d8d2c6", .7), e)
        ball("knob", .035, mat("#c9a552", .25, metal=1), e, (.36, -.07, 1.0))
    elif t == "crate":
        w, d, h = s or (.8, .8, .8)
        box("body", (w * .95, d * .95, h * .95), (0, 0, h * .025), mat(c, .9), e)
        for x in (-1, 1):
            for z in (0, h - .09):
                box("rail", (w, .05, .09), (0, x * (d / 2 - .02), z), wood, e)
                box("rail", (.05, d, .09), (x * (w / 2 - .02), 0, z), wood, e)
            for y in (-1, 1):
                box("post", (.09, .09, h), (x * (w / 2 - .04), y * (d / 2 - .04), 0), wood, e)
    elif t == "barrel":
        lathe("barrel", [(.27, 0), (.30, .03), (.30, .29), (.315, .31), (.30, .33), (.30, .57), (.315, .59), (.30, .61),
                         (.30, .85), (.27, .88)], mat(c, .5), e)
    elif t == "rock":
        ob = ball("rock", .55, mat(c, .95, second="#5e5c57", scale=2.5), e, (0, 0, .18), (1.2, .9, .75), seg=12)
        for v in ob.data.vertices:
            v.co *= 1 + rnd.uniform(-.09, .09)
    elif t == "fence":
        w = (s or (4, .1, 1))[0]
        for i in range(max(2, int(w / .22))):
            box("picket", (.10, .025, 1.0), (-w / 2 + .11 + i * .22, 0, .05), mat("#ded9cd", .8), e, bevel=.01)
        for z in (.3, .75):
            box("rail", (w, .05, .08), (0, .03, z), mat("#ded9cd", .8), e)
    elif t == "screen":
        w, d, h = s or (1.4, .06, .8)
        box("bezel", (w + .06, d, h + .06), (0, .02, 0), mat("#15161a", .4), e, bevel=.01)
        box("glow", (w, .02, h), (0, -d / 2 + .005, .03), mat(c, .4, emit=5), e)
    elif t == "sphere":
        r = (s or (1, 1, 1))[2] / 2
        ball("sphere", r, mat(c, .4), e, (0, 0, r))
    elif t == "cylinder":
        w, _, h = s or (.8, .8, 1)
        lathe("cylinder", [(w / 2, 0), (w / 2, h)], mat(c, .5), e, seg=32)
    else:
        box("box", s or (1, 1, 1), (0, 0, 0), mat(c, .6), e, bevel=.015)
    e.scale = (p["scale"],) * 3
    return e


def _point(parent, loc, color, watts):
    if not watts:
        return
    lamp = bpy.data.lights.new("lamp", "POINT")
    lamp.energy, lamp.color, lamp.shadow_soft_size = watts, _rgb(color), .15
    ob = bpy.data.objects.new("lamp", lamp)
    ob.location, ob.parent = loc, parent
    _coll.objects.link(ob)


# --------------------------------------------------------------- locations

def make_set(loc, lit, rnd, keep_clear):
    """Scenery around the playing area. Returns walls to hide when the camera is behind them."""
    use_collection("Set")
    walls = []

    def clear(x, y, r):
        return all(math.hypot(x - a, y - b) > r for a, b in keep_clear)

    def scatter(kind, count, near, far, color="#4e7a3a", r=3.0, scale=(.8, 1.35), avoid=lambda x, y: False):
        placed, tries = 0, 0
        while placed < count and tries < count * 20:
            tries += 1
            a, d = rnd.uniform(0, 6.283), near + (far - near) * rnd.random() ** .7
            x, y = cos(a) * d, sin(a) * d
            if not clear(x, y, r) or avoid(x, y):
                continue
            e = make_prop({"id": "scenery", "type": kind, "color": color, "size": None, "scale": rnd.uniform(*scale)}, False, rnd)
            e.location, e.rotation_euler = (x, y, 0), (0, 0, rnd.uniform(0, 6.283))
            placed += 1

    def row(y, facing, gap=None):
        x = -34
        while x < 34:
            w, h = rnd.uniform(7, 11), rnd.uniform(7, 14)
            if not (gap and gap[0] < x + w / 2 < gap[1]):
                e = make_prop({"id": "building", "type": "building", "size": (w, 7, h), "scale": 1,
                               "color": rnd.choice(["#a3745c", "#b9a88f", "#8f8d88", "#93684f", "#a7a79c"])}, lit, rnd)
                e.location, e.rotation_euler = (x + w / 2, y, 0), (0, 0, rad(facing + 90))
            x += w + rnd.choice([0, 0, .8])

    if loc == "street":
        ground("road", mat("#3c3e42", .95, second="#46484d", scale=1.5))
        for s in (1, -1):
            box("pavement", (90, 3.6, .02), (0, s * 7.6, 0), mat("#9a968d", .9, second="#8a867e", scale=1), bevel=0)
            box("kerb", (90, .16, .14), (0, s * 5.75, 0), mat("#b5b1a8", .9))
        for i in range(-14, 15):
            box("dash", (1.6, .14, .006), (i * 3.2, 0, 0), mat("#d9d5c4", .8))
        row(13.2, 270), row(-13.2, 90)
        for x in (-16, -5.5, 5.5, 16):
            for s in (1, -1):
                if clear(x, s * 6.4, 1.2):
                    e = make_prop({"id": "lamp_post", "type": "lamp_post", "color": "#444444", "size": None, "scale": 1}, lit, rnd)
                    e.location, e.rotation_euler = (x, s * 6.4, 0), (0, 0, 0 if s > 0 else math.pi)
    elif loc == "alley":
        ground("paving", mat("#45464a", .7, second="#34353a", scale=1.3))
        row(6.6, 270), row(-6.6, 90)
        for kind, n in (("crate", 4), ("barrel", 4)):
            for _ in range(n):
                x, y = rnd.uniform(-11, 11), rnd.choice([-1, 1]) * 2.45
                if clear(x, y, 1.6):
                    e = make_prop({"id": "clutter", "type": kind, "color": "#8a3b2e" if kind == "barrel" else "#a9804f", "size": None, "scale": .9}, False, rnd)
                    e.location, e.rotation_euler = (x, y, 0), (0, 0, rnd.uniform(0, 3))
    elif loc in ("park", "field", "forest"):
        ground("grass", mat("#6d8c45", 1, second="#577a3a", scale=.5), bumps=.0 if loc == "park" else 2.6, flat=11)
        if loc == "park":
            box("path", (90, 2.6, .012), (0, 0, 0), mat("#b8a68a", 1, second="#a8967b", scale=2))
            scatter("tree", 26, 7, 38, avoid=lambda x, y: abs(y) < 3.2)
            for x in (-6.5, 6.5):
                if clear(x, 2.2, 1.4):
                    e = make_prop({"id": "bench", "type": "bench", "color": "#7d5b3e", "size": None, "scale": 1}, False, rnd)
                    e.location = (x, 2.2, 0)
        elif loc == "field":
            scatter("tree", 7, 26, 44)
            scatter("rock", 8, 7, 24, "#7c7a75", scale=(.4, 1.1))
        else:
            scatter("tree", 85, 5.5, 34, "#3f6a35", scale=(1.1, 1.9), r=2.8)
            scatter("rock", 9, 5, 22, "#6d6f68", r=2, scale=(.4, 1.2))
    elif loc in ("desert", "beach"):
        ground("sand", mat("#d8b98a", 1, second="#caa673", scale=.4), bumps=3.4 if loc == "desert" else 0, flat=10)
        scatter("rock", 12 if loc == "desert" else 6, 8, 34, "#a5795a" if loc == "desert" else "#7c7a75", scale=(.5, 2.4 if loc == "desert" else 1.1),
                avoid=(lambda x, y: False) if loc == "desert" else (lambda x, y: y > 5))
        if loc == "beach":
            box("sea", (170, 80, .03), (0, 50, 0), mat("#2f7f93", .12, second="#246c82", scale=.3))
            box("foam", (170, .7, .036), (0, 10.0, 0), mat("#eef4f2", .8))
    elif loc == "rooftop":
        box("roof", (18, 14, .3), (0, 0, -.3), mat("#6f6d6a", .95, second="#5f5d5b", scale=1))
        for x, y, w, d in ((0, 7, 18.3, .3), (0, -7, 18.3, .3), (9, 0, .3, 14), (-9, 0, .3, 14)):
            box("parapet", (w, d, .85), (x, y, 0), mat("#8b8781", .9))
        if clear(6, 4.4, 2.4):
            box("vent", (2, 1.6, 1.3), (6, 4.4, 0), mat("#a3a7aa", .5, metal=.5), bevel=.03)
        for _ in range(46):
            a, d = rnd.uniform(0, 6.283), rnd.uniform(26, 70)
            w, h = rnd.uniform(7, 13), rnd.uniform(12, 42)
            e = make_prop({"id": "skyline", "type": "building", "size": (w, w, h), "scale": 1,
                           "color": rnd.choice(["#7f848c", "#8f8a83", "#6f757e"])}, lit, rnd)
            e.location, e.rotation_euler = (cos(a) * d, sin(a) * d, -24), (0, 0, round(a / 1.5708) * 1.5708 - 1.5708)
    elif loc in ("room", "warehouse"):
        room = loc == "room"
        ext = [max([abs(p[i]) for p in keep_clear] + [0]) for i in (0, 1)]
        w, d, h = (max(6.4, ext[0] * 2 + 2.4), max(5.4, ext[1] * 2 + 2.4), 2.8) if room else (max(22, ext[0] * 2 + 5), max(16, ext[1] * 2 + 5), 6.5)
        wm = mat("#c9bfae", .95) if room else mat("#85878a", .95, second="#75777b", scale=.5)
        box("floor", (w, d, .1), (0, 0, -.1), mat("#8a6444", .5, second="#7a5638", scale=2) if room else mat("#7b7b78", .8, second="#6b6b69", scale=.8))
        for name, size, at, n in (("back", (w, .12, h), (0, d / 2 + .06, 0), (0, 1)), ("front", (w, .12, h), (0, -d / 2 - .06, 0), (0, -1)),
                                  ("left", (.12, d, h), (-w / 2 - .06, 0, 0), (-1, 0)), ("right", (.12, d, h), (w / 2 + .06, 0, 0), (1, 0))):
            group = [box(f"wall_{name}", size, at, wm)]
            along, inner = (Vector((n[1], n[0], 0)), Vector((-n[0], -n[1], 0)) * .07)
            if room:
                sz = lambda l, t, z: (l, t, z) if n[1] else (t, l, z)  # noqa: E731
                group.append(box("skirting", sz(w if n[1] else d, .03, .10), Vector(at) + inner, mat("#efe9dd", .7)))
                if name in ("back", "left"):
                    c = Vector(at) + inner + along * .9
                    sky = mat("#1b2a48", .3, emit=.6) if lit else mat("#cfe6ff", .3, emit=3)
                    group.append(box("window", sz(1.5, .03, 1.2), c + Vector((0, 0, .95)), sky))
                    for k, (l, z, o, zz) in enumerate(((1.66, .08, 0, .88), (1.66, .08, 0, 2.14), (.08, 1.18, -.79, .96), (.08, 1.18, .79, .96), (.05, 1.18, 0, .96))):
                        group.append(box(f"frame{k}", sz(l, .07, z), c + along * o + Vector((0, 0, zz)), mat("#efe9dd", .7)))
            else:
                L = w if n[1] else d
                for i in range(int(L // 4) + 1):
                    group.append(box("column", (.3, .3, h), Vector(at) + inner * 2 + along * (i * 4 - L / 2 + .3), mat("#5b5f64", .6)))
            walls.append({"n": n, "at": (w / 2 if n[0] else d / 2), "objects": group})
        top = [box("ceiling", (w, d, .1), (0, 0, h), mat("#ece8e0", .95) if room else mat("#5d6064", .9))]
        walls.append({"n": None, "at": h, "objects": top})
        for x in ([0] if room else [-6, 0, 6]):
            a = bpy.data.lights.new("ceiling_light", "AREA")
            a.size, a.energy = (1.4, (45 if lit else 120)) if room else (2.4, (260 if lit else 620))
            a.color = _rgb("#ffd9a8") if lit else (1, .96, .9)
            ob = bpy.data.objects.new("ceiling_light", a)
            ob.location = (x, 0, h - .08)
            _coll.objects.link(ob)
    else:
        ground("cyc", mat("#b9bbc0", .95), size=300)
    return walls


# ---------------------------------------------------------------- lighting

LIGHT = {  # sun (colour, strength, elevation, azimuth), sky (horizon, zenith, strength), exposure, camera-side fill
    "day": (("#fff2dc", 3.6, 48, -60), ("#cfe0f0", "#5f94d0", .75), 0.0, 1.0),
    "golden_hour": (("#ffb066", 4.0, 13, -28), ("#f6b98a", "#6d8cc0", .85), 0.35, 1.3),
    "overcast": (("#dfe6ee", .9, 60, -50), ("#c3cad2", "#9aa6b4", .95), 0.0, .7),
    "night": (("#8fb0ff", .55, 42, -130), ("#1c2947", "#0a1226", .55), 0.5, 1.0),
    "neon": (("#7a6cff", .30, 40, -130), ("#2a1748", "#0b0a22", .55), 0.5, 1.2),
    "horror": (("#a9c7c0", 1.3, 55, 100), ("#2a3a3f", "#0d1417", 1.1), 0.7, 1.0),
}


def light_world(spec):
    scene = bpy.context.scene
    (sc, ss, el, az), (hor, zen, strength), exposure, _ = LIGHT[spec["lighting"]]
    interior = spec["location"] in ("room", "warehouse")
    use_collection("Lights")
    sun = bpy.data.lights.new("Sun", "SUN")
    sun.color, sun.energy, sun.angle = _rgb(sc), ss * (.35 if interior else 1), rad(2)
    ob = bpy.data.objects.new("Sun", sun)
    ob.rotation_euler = (rad(90 - el), 0, rad(az))
    _coll.objects.link(ob)
    w = bpy.data.worlds.new("Sky")
    scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    co, sep, ramp = (nt.nodes.new(f"ShaderNode{n}") for n in ("TexCoord", "SeparateXYZ", "ValToRGB"))
    ramp.color_ramp.elements[0].color, ramp.color_ramp.elements[1].color = (*_rgb(hor), 1), (*_rgb(zen), 1)
    ramp.color_ramp.elements[1].position = .55
    nt.links.new(co.outputs["Generated"], sep.inputs[0])
    nt.links.new(sep.outputs[2], ramp.inputs[0])
    bg = nt.nodes["Background"]
    nt.links.new(ramp.outputs[0], bg.inputs[0])
    bg.inputs[1].default_value = strength * (.6 if interior else 1)
    scene.view_settings.exposure = exposure
    if spec["lighting"] == "neon":
        for x, col in ((-5, "#ff2fa0"), (5, "#22d3ff")):
            a = bpy.data.lights.new("Neon", "AREA")
            a.color, a.energy, a.size = _rgb(col), 700, 2.5
            ob = bpy.data.objects.new("Neon", a)
            ob.location = (x, 3.0, 3.4) if not interior else (x * .5, 1.8, 2.3)
            ob.rotation_euler = (Vector((0, 0, 1)) - ob.location).to_track_quat("-Z", "Y").to_euler()
            _coll.objects.link(ob)


# ----------------------------------------------------------------- cameras

LENS = {"extreme_wide": 24, "wide": 28, "full": 40, "medium": 50, "close_up": 75, "extreme_close_up": 100, "over_shoulder": 45, "pov": 32}
MIN_H = {"extreme_wide": 11.0, "wide": 3.6, "full": 2.1, "medium": .95, "close_up": .46, "extreme_close_up": .25}
ELEV = {"eye": 4, "low": -13, "high": 30, "overhead": 80, "dutch": 4}
SENSOR = 36.0


class Shot:
    """Works out where a camera has to be for a framing, then keys its move."""

    def __init__(self, stage, index, spec):
        self.s, self.i, self.spec = stage, index, spec
        w, h = stage.res
        self.aspect = w / h
        self.lens = spec["lens"] or LENS[spec["framing"]]
        self.notes = []

    def vfov(self):
        a = self.aspect
        return 2 * math.atan(SENSOR / (max(a, 1) * 2 * self.lens)) if a >= 1 else 2 * math.atan(SENSOR / (2 * self.lens))

    def frame_points(self):
        st, fr = self.s, self.spec["framing"]
        ids = self.spec["subjects"] or ([c for c in st.chars] or list(st.props))
        pts, heads = [], []
        for k in ids:
            if k in st.chars:
                ch = st.chars[k]
                head = ch.head.matrix_world.translation.copy()
                heads.append(head)
                if fr in ("extreme_wide", "wide", "full"):
                    pts += [j.matrix_world.translation.copy() for j in ch.joints] + [head + Vector((0, 0, .16))]
                elif fr == "medium":
                    pts += [head + Vector((x, y, .15 * ch.height)) for x, y in ((.3, 0), (-.3, 0), (0, .3), (0, -.3))]
                    pts.append(head - Vector((0, 0, .62 * ch.height)))
                else:
                    pts.append(head + Vector((0, 0, (.0 if fr == "extreme_close_up" else -.035) * ch.height)))
            else:
                pts += st.prop_corners(k)
        lo = Vector([min(p[i] for p in pts) for i in range(3)])
        hi = Vector([max(p[i] for p in pts) for i in range(3)])
        return ids, pts, heads, (lo + hi) / 2

    def base_azimuth(self, ids):
        """World angle from the subject to the camera. Keeps to the -Y side of the line of action."""
        st, az = self.s, self.spec["azimuth"]
        people = [st.chars[k] for k in ids if k in st.chars]
        if len(people) == 1 and self.spec["framing"] not in ("wide", "extreme_wide"):
            face = st.facing[people[0].id]
            if az is not None:
                return face + az
            return min((face + 32, face - 32), key=lambda a: sin(rad(a)))
        if len(people) == 2 and self.spec["framing"] != "extreme_wide":
            a, b = (p.head.matrix_world.translation for p in people)
            line = math.degrees(math.atan2(b.y - a.y, b.x - a.x))
            base = min((line + 90, line - 90), key=lambda x: sin(rad(x)))
        elif len(ids) == 1 and ids[0] in st.props:
            base = st.facing[ids[0]] + 35
            return base if az is None else st.facing[ids[0]] + az
        else:
            base = -90
        return base + (az if az is not None else 18)

    def solve(self):
        """Sets self.target, self.dist, self.az, self.el (or an explicit eye point)."""
        fr = self.spec["framing"]
        self.eye = None
        self.hide = []
        if fr in ("over_shoulder", "pov"):
            return self._from_character(fr)
        ids, pts, heads, centre = self.frame_points()
        self.target, self.el = centre, ELEV[self.spec["angle"]]
        base = self.base_azimuth(ids)
        margin = {"extreme_wide": 1.0, "wide": 1.5, "full": 1.18, "medium": 1.08}.get(fr, 1.35)
        best = None
        for off in (0, 14, -14, 28, -28, 45, -45, 70, -70, 100, -100, 135, -135, 180):
            self.az = base + off
            d = self._fit(pts, margin, MIN_H[fr])
            free = self._clear(heads or [centre], self._eye(d), ids)
            crowd = self._foreground(self._eye(d), ids)
            score = free - crowd - abs(off) / 500
            if best is None or score > best[0]:
                best = (score, off, d, free)
            if free > .985 and not crowd:
                break
        _, off, self.dist, free = best
        self.az = base + off
        if off:
            self.notes.append(f"camera swung {off:+d} degrees to clear an obstruction")
        if free < .985:
            keep = max(.25, free - .06)
            self.dist *= keep
            self.lens = max(16, self.lens * keep)
            self.notes.append("camera moved in, in front of an obstruction it could not avoid")

    def _from_character(self, fr):
        st = self.s
        a = st.chars[self.spec["subjects"][0]]
        k = self.spec["subjects"][1]
        ha = a.head.matrix_world.translation.copy()
        hb = st.chars[k].head.matrix_world.translation.copy() if k in st.chars else sum(st.prop_corners(k), Vector()) / 8
        d = (hb - ha)
        flat = Vector((d.x, d.y, 0)).normalized() if d.xy.length > .01 else Vector((0, 1, 0))
        side = flat.cross(Vector((0, 0, 1)))
        if side.y > 0:
            side = -side  # stay on the -Y side of the line
        self.target = hb.copy()
        if fr == "pov":
            self.eye = ha + flat * .16
            self.hide = a.parts
        else:
            self.eye = ha - flat * .85 + side * .42 + Vector((0, 0, .10))
            self.target = hb - side * .10 + Vector((0, 0, -.06))
        self.el, self.az, self.dist = 0, 0, (self.eye - self.target).length

    def _basis(self):
        d = Vector((cos(rad(self.az)) * cos(rad(self.el)), sin(rad(self.az)) * cos(rad(self.el)), sin(rad(self.el))))
        right = Vector((-sin(rad(self.az)), cos(rad(self.az)), 0))
        return d, right, d.cross(right)

    def _fit(self, pts, margin, min_h):
        d, right, up = self._basis()
        tv = math.tan(self.vfov() / 2)
        th = tv * self.aspect
        us, vs = [(p - self.target).dot(right) for p in pts], [(p - self.target).dot(up) for p in pts]
        self.target = self.target + right * (max(us) + min(us)) / 2 + up * (max(vs) + min(vs)) / 2
        need = min_h / 2 / tv
        for p in pts:
            r = p - self.target
            need = max(need, r.dot(d) + margin * max(abs(r.dot(up)) / tv, abs(r.dot(right)) / th))
        return need + .05

    def _eye(self, dist):
        eye = self.target + self._basis()[0] * dist
        eye.z = max(eye.z, .18)
        return eye

    def _foreground(self, eye, ids):
        """Share of the frame filled by something much nearer than the subject, such as a
        wall the camera has backed into. Traced over a grid of points across the picture."""
        st, dg = self.s, bpy.context.evaluated_depsgraph_get()
        own = {o for k in ids for o in st.parts(k)}
        fwd = (self.target - eye).normalized()
        right = fwd.cross(Vector((0, 0, 1))).normalized()
        up, tv, hits = right.cross(fwd), math.tan(self.vfov() / 2), 0
        reach = (self.target - eye).length * .45
        steps = (-.9, -.45, 0, .45, .9)
        for u in steps:
            for v in steps:
                d = (fwd + right * u * tv * self.aspect + up * v * tv).normalized()
                hit, _, nrm, _, ob, _ = st.scene.ray_cast(dg, eye, d, distance=reach)
                ground_level = hit and nrm.z > .9  # the floor in front of a low camera is fine
                if hit and not ground_level and not (ob.original in own or ob.original in st.wall_parts or ob.original in st.glass):
                    hits += 1
        return hits / len(steps) ** 2 if hits > 1 else 0  # one ray is a lamp post, not a wall

    def _clear(self, points, eye, ids):
        """Smallest unobstructed fraction of the sight line from the subjects to the camera."""
        st, dg = self.s, bpy.context.evaluated_depsgraph_get()
        own = {o for k in ids for o in st.parts(k)}
        own |= {o for k in ids if k in st.chars and self.spec["cast"][k]["on"] for o in st.parts(self.spec["cast"][k]["on"])}
        seen = []
        for p in points:
            total = (eye - p).length
            pos, dirn = p.copy(), (eye - p).normalized()
            for _ in range(60):
                left = total - (pos - p).length
                hit, at, _, _, ob, _ = st.scene.ray_cast(dg, pos, dirn, distance=max(left, 0))
                if not hit:
                    break
                if ob.original in own or ob.original in st.wall_parts or ob.original in st.glass:
                    pos = at + dirn * .01
                    continue
                seen.append((at - p).length / total)
                break
            if not hit:
                seen.append(1.0)
        # A group shot tolerates someone being partly hidden; a one- or two-shot does not.
        seen = seen or [1.0]
        return min(seen) if len(seen) < 3 else sorted(seen)[len(seen) // 2]

    def pose_at(self, t):
        """(eye, target) at t in 0..1 through the move."""
        mv = self.spec["move"]
        k = t - .5
        eye = self.eye.copy() if self.eye else None
        tgt = self.target.copy()
        dist, az, el = self.dist, self.az, self.el
        if eye is None:
            if mv == "orbit":
                self.az = az + 36 * k
            if mv == "crane_up":
                self.el = el + 26 * k
            if mv in ("push_in", "pull_out"):
                dist *= 1 - .34 * k * (1 if mv == "push_in" else -1)
            eye = self._eye(dist)
            self.az, self.el = az, el
        elif mv in ("push_in", "pull_out"):
            eye += (tgt - eye) * .16 * k * (1 if mv == "push_in" else -1)
        right = (tgt - eye).cross(Vector((0, 0, 1))).normalized()
        if mv.startswith("truck"):
            shift = right * (.42 * self.dist * k * (1 if mv.endswith("right") else -1))
            eye, tgt = eye + shift, tgt + shift
        if mv.startswith("pan"):
            tgt = tgt + right * (.50 * self.dist * k * (1 if mv.endswith("right") else -1))
        return eye, tgt

    def build(self, start, end, travel):
        """Create and key the camera. `travel(t)` is the subjects' displacement from mid-shot."""
        cam = bpy.data.cameras.new(f"Shot {self.i + 1:02d}")
        ob = bpy.data.objects.new(cam.name, cam)
        use_collection("Cameras").objects.link(ob)
        cam.lens, cam.sensor_width, cam.sensor_fit, cam.clip_start = self.lens, SENSOR, "AUTO", .03
        moving = self.spec["move"] != "static"
        eyes = []
        for t in ([0, .25, .5, .75, 1] if moving else [.5]):
            eye, tgt = self.pose_at(t)
            if self.spec["move"] == "follow":
                eye, tgt = eye + travel(t), tgt + travel(t)
            q = (tgt - eye).to_track_quat("-Z", "Y")
            if self.spec["angle"] == "dutch":
                q = q @ Euler((0, 0, rad(12))).to_quaternion()
            ob.location, ob.rotation_mode = eye, "QUATERNION"
            if eyes and ob.rotation_quaternion.dot(q) < 0:
                q.negate()
            ob.rotation_quaternion = q
            f = start + t * (end - start)
            ob.keyframe_insert("location", frame=f)
            ob.keyframe_insert("rotation_quaternion", frame=f)
            eyes.append(eye)
        eye, tgt = self.pose_at(.5)
        cam.dof.use_dof = self.spec["framing"] in ("close_up", "extreme_close_up", "over_shoulder", "medium")
        cam.dof.focus_distance, cam.dof.aperture_fstop = (tgt - eye).length, 4.0
        self._fill(eye, tgt, start, end)
        return ob, eyes

    def _fill(self, eye, tgt, start, end):
        """Soft key from beside the camera so faces read in every panel."""
        lum = {"day": 1, "golden_hour": .8, "overcast": .7, "night": .42, "neon": .32, "horror": .42}[self.s.spec["lighting"]]
        d = max(1.2, min(6, (eye - tgt).length))
        a = bpy.data.lights.new(f"Fill {self.i + 1:02d}", "AREA")
        a.energy, a.size = 16 * d * d * lum * LIGHT[self.s.spec["lighting"]][3], d * .5
        a.color = _rgb({"night": "#c9d8ff", "neon": "#e3c8ff", "horror": "#cfe3d6", "golden_hour": "#ffdcb8"}.get(self.s.spec["lighting"], "#fff6ea"))
        ob = bpy.data.objects.new(a.name, a)
        f = (tgt - eye).normalized()
        ob.location = tgt - f * d + f.cross(Vector((0, 0, 1))) * -d * .55 + Vector((0, 0, d * .42))
        ob.location.z = max(ob.location.z, .6)
        ob.rotation_euler = (tgt - ob.location).to_track_quat("-Z", "Y").to_euler()
        ob.visible_camera = False
        use_collection("Lights").objects.link(ob)
        self.s.hide([ob], *(j for j in range(len(self.s.spec['shots'])) if j != self.i))


# ------------------------------------------------------------------- stage

class Stage:
    def __init__(self, spec):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        _mats.clear()
        self.spec, self.scene = spec, bpy.context.scene
        self.res = ASPECT[spec["aspect"]]
        rnd = random.Random(spec["title"])
        lit = spec["lighting"] in ("night", "neon", "horror")
        clear = []
        for s in spec["shots"]:
            for st in list(s["cast"].values()) + list(s["set"].values()):
                clear += [p[:2] for p in (st["position"], st["move_to"]) if p]
        clear = [tuple(p) for p in {tuple(p) for p in clear}]
        self.walls = make_set(spec["location"], lit, rnd, clear)
        self.wall_parts = {o for w in self.walls for o in w["objects"]}
        self.props = {p["id"]: make_prop(p, lit, rnd) for p in spec["props"]}
        self.kinds = {p["id"]: p["type"] for p in spec["props"]}
        self.chars = {c["id"]: Character(c) for c in spec["characters"]}
        glass = {m for k, m in _mats.items() if k[-1]}
        self.glass = {o for o in bpy.data.objects if o.type == "MESH" and o.data.materials and o.data.materials[0] in glass}
        light_world(spec)
        self.last = sum(self.frames(s) for s in spec["shots"])
        self.facing, self.notes, self.panels = {}, [], []
        self.hidden = {}  # object -> shots it is hidden in
        self._shots()
        self._key_hidden()
        self._finish()

    def hide(self, objects, *shots):
        for o in objects:
            self.hidden.setdefault(o, set()).update(shots)

    def _key_hidden(self):
        for o, shots in self.hidden.items():
            for p in self.panels:
                o.hide_render = o.hide_viewport = p["index"] in shots
                o.keyframe_insert("hide_render", frame=p["start"])
                o.keyframe_insert("hide_viewport", frame=p["start"])

    @staticmethod
    def frames(s):
        return max(2, round(s["seconds"] * FPS))

    def parts(self, k):
        root = self.chars[k].root if k in self.chars else self.props[k]
        return [root] + list(root.children_recursive)

    def prop_corners(self, k):
        pts = [o.matrix_world @ Vector(c) for o in self.parts(k) if o.type == "MESH" for c in o.bound_box]
        return [Vector((f(p.x for p in pts), g(p.y for p in pts), h(p.z for p in pts)))
                for f in (min, max) for g in (min, max) for h in (min, max)]

    def _place(self, cid, st, sets):
        """World position and facing (degrees) for one character at the start of a shot."""
        pos, face = Vector(st["position"]), st["facing"]
        if st["on"]:
            p = next(p for p in self.spec["props"] if p["id"] == st["on"])
            ps = sets[st["on"]]
            x, y, hip = SEAT_POINTS[p["type"]][st["seat"]]
            local = Matrix.Rotation(rad(ps["facing"] + 90), 3, "Z") @ Vector((x, y, 0)) * p["scale"]
            scale = self.chars[cid].height
            seated = st["pose"] == "sit"
            pos = Vector(ps["position"]) + local
            pos.z += hip * p["scale"] - (_hip_height(POSES[self._seated_pose(st)]) * scale if seated else (.12 if st["pose"] == "lie" else 0))
            if face is None:
                face = ps["facing"]
            if st["pose"] == "lie":  # lie along the furniture, head at its back
                pos += Matrix.Rotation(rad(ps["facing"] + 90), 3, "Z") @ Vector((0, .75, 0))
        return pos, face

    def _seated_pose(self, st):
        """Car seats are low, with the legs stretched out in front."""
        if st["pose"] == "sit" and st["on"] and self.kinds[st["on"]] == "car":
            return "drive" if st["seat"] == 0 else "ride"
        return st["pose"]

    def _shots(self):
        frame = 1
        for i, s in enumerate(self.spec["shots"]):
            n = self.frames(s)
            start, end = frame, frame + n - 1
            mid = (start + end) // 2
            ends = {}
            for k, st in s["set"].items():
                a, b = Vector(st["position"]), Vector(st["move_to"] or st["position"])
                ob = self.props[k]
                for f, p in ((start, a), (end, b)):
                    ob.location, ob.rotation_euler = p, (0, 0, rad(st["facing"] + 90))
                    ob.keyframe_insert("location", frame=f)
                    ob.keyframe_insert("rotation_euler", frame=f)
                self.facing[k] = st["facing"]
                ends[k] = (a, b)
            spots = {}
            for k, st in s["cast"].items():
                a, face = self._place(k, st, s["set"])
                b = Vector(st["move_to"]) if st["move_to"] else (a + ends[st["on"]][1] - ends[st["on"]][0] if st["on"] else a)
                spots[k] = (a, b, face)
            for k, st in s["cast"].items():
                a, b, face = spots[k]
                if isinstance(face, str):  # look at someone or something
                    t = sum(spots[face][:2], Vector()) / 2 if face in spots else sum(ends[face], Vector()) / 2
                    v = t - (a + b) / 2
                    face = math.degrees(math.atan2(v.y, v.x)) if v.xy.length > .01 else 270
                elif face is None:
                    v = b - a
                    if v.xy.length > .05:
                        face = math.degrees(math.atan2(v.y, v.x))
                    else:  # nobody said: turn to the nearest other character, else to camera
                        near = min((spots[o][0] - a for o in spots if o != k), key=lambda q: q.xy.length, default=None)
                        face = math.degrees(math.atan2(near.y, near.x)) if near is not None and near.xy.length > .01 else 270
                look = 0.0
                if st["on"] and st["pose"] in ("sit", "lie"):  # the seat sets the body; only the head turns
                    seat = s["set"][st["on"]]["facing"]
                    look = max(-95, min(95, (face - seat + 180) % 360 - 180)) if st["pose"] == "sit" else 0
                    face = seat
                self.facing[k] = face + look
                self._perform(self.chars[k], self._seated_pose(st), a, b, face, start, end, look)
                if st["on"] and self.kinds[st["on"]] == "car":
                    self.hide(self.chars[k].lower_legs, i)
            self.scene.frame_set(mid)
            bpy.context.view_layer.update()
            shot = Shot(self, i, s)
            shot.solve()
            movers = [spots[k] for k in s["subjects"] if k in spots] or list(spots.values())
            movers += [ends[k] for k in s["subjects"] if k in ends]
            delta = sum(((m[1] - m[0]) for m in movers), Vector()) / len(movers) if movers else Vector()
            cam, eyes = shot.build(start, end, lambda t, d=delta: d * (t - .5))
            for w in self.walls:  # open up any wall or ceiling the camera sits behind
                nrm, at = w["n"], w["at"]
                if any((e.z > at - .05) if nrm is None else (e.x * nrm[0] + e.y * nrm[1] > at - .05) for e in eyes):
                    self.hide(w["objects"], i)
            if shot.hide:
                self.hide(shot.hide, i)
            mk = self.scene.timeline_markers.new(cam.name, frame=start)
            mk.camera = cam
            self.notes += [f"Shot {i + 1}: {m}" for m in shot.notes]
            self.panels.append({"index": i, "camera": cam.name, "start": start, "end": end, "frame": mid,
                                "lens": round(shot.lens), "distance": round(shot.dist, 2), "notes": shot.notes})
            frame = end + 1

    def _perform(self, ch, pose, a, b, face, start, end, look=0.0):
        travel = (b - a).length
        if pose in ("walk", "run"):
            stride = (1.45 if pose == "walk" else 2.5) * ch.height
            cycles = max(1, round(travel / stride)) if travel > .1 else max(1, round((end - start) / FPS * (1 if pose == "walk" else 1.5)))
            steps = min(cycles * 8, max(2, (end - start)))
            # Phase is offset so the storyboard frame (mid-shot) catches a full stride.
            shift = -(cycles / 2)
            for j in range(steps + 1):
                t = j / steps
                ch.key(start + t * (end - start), a.lerp(b, t), face, pose, phase=cycles * t + shift)
        else:
            ch.key(start, a, face, pose, look=look)
            ch.key(end, b, face, pose, look=look)

    def _finish(self):
        sc = self.scene
        for act in bpy.data.actions:  # straight in-betweens; no overshoot between shots
            for layer in act.layers:
                for strip in layer.strips:
                    for bag in strip.channelbags:
                        for fc in bag.fcurves:
                            for k in fc.keyframe_points:
                                k.interpolation = "CONSTANT" if fc.data_path.startswith("hide_") else "LINEAR"
        sc.name = "Storyboard"
        sc.frame_start, sc.frame_end = 1, self.last
        sc.render.fps = FPS
        sc.render.resolution_x, sc.render.resolution_y = self.res
        sc.render.engine = "CYCLES"
        cy = sc.cycles
        cy.device, cy.use_denoising, cy.denoiser = "CPU", True, "OPENIMAGEDENOISE"
        cy.max_bounces, cy.diffuse_bounces, cy.glossy_bounces, cy.transparent_max_bounces = 5, 3, 2, 12
        cy.caustics_reflective = cy.caustics_refractive = False
        cy.sample_clamp_indirect = 4
        sc.render.use_persistent_data = True
        sc.view_settings.view_transform = "AgX"
        sc.view_settings.look = "AgX - Medium High Contrast"
        if self.spec["style"] == "clay":
            clay = mat("#b9b4ab", .85)
            sc.view_layers[0].material_override = clay
        sc.camera = bpy.data.objects[self.panels[0]["camera"]]
        sc.frame_set(self.panels[0]["frame"])

    # Rendering ---------------------------------------------------------------
    def use_gpu(self):
        """Render on NVIDIA cards only. Returns their names; raises if Blender sees none,
        because a quiet fall back to the CPU would look like a very slow GPU."""
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for kind in ("OPTIX", "CUDA"):  # OptiX needs an RTX card; CUDA covers the rest
            try:
                prefs.compute_device_type = kind
            except TypeError:  # this build of Blender lacks it (macOS)
                continue
            prefs.refresh_devices()
            cards = [d for d in prefs.devices if d.type == kind]
            if cards:
                for d in prefs.devices:
                    d.use = d.type == kind
                self.scene.cycles.device = "GPU"
                self.scene.cycles.denoising_use_gpu = True
                return [d.name for d in cards]
        raise RuntimeError("Blender found no NVIDIA graphics card. Update the NVIDIA driver and try again.")

    def render(self, frame, camera, path, samples, percent=100):
        sc = self.scene
        sc.frame_set(frame)
        sc.camera = bpy.data.objects[camera]
        sc.cycles.samples = samples
        sc.render.resolution_percentage = percent
        sc.render.image_settings.file_format = "PNG"
        sc.render.image_settings.compression = 15
        sc.render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        sc.render.resolution_percentage = 100
