"""Contact sheet: python3 grid.py <dir> <out.png>"""
import sys, os
from PIL import Image
d, out = sys.argv[1:3]
names = ([f"a{i}" for i in range(8)] + ["w0", "w1", "w2", "w3", "s0", "s1", "s2", "up"]
         + ["f0", "f1", "f2", "c0", "c1", "b0", "b1", "b2", "g0", "g1"])
S, C = 260, 8
rows = (len(names) + C - 1) // C
im = Image.new("RGB", (C * S, rows * S), (40, 40, 40))
for k, n in enumerate(names):
    p = os.path.join(d, n + ".png")
    if os.path.exists(p):
        im.paste(Image.open(p).convert("RGB").resize((S, S)), ((k % C) * S, (k // C) * S))
im.save(out)
