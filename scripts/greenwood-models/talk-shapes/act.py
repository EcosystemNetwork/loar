"""Face and head acting from a voice: python3 act.py <wav> <cues.json> <mood> prints the checks.
act(wav, cues, mood, fps) -> (list of morph weights, list of head angles in degrees (nod, turn, tilt), info). Only numpy.
The loudness and pitch of the voice find the stressed words; those carry a nod and a brow move. Blinks are uneven and like pauses."""
import json, sys, wave, zlib
import numpy as np
from shapes import SHAPES
MOODS = {  # resting face, what a stressed word adds, nod size in degrees, blinks a minute
 "neutral":  ({}, {"browInnerUp": .45, "browOuterUp": .55}, 3.5, 17),
 "friendly": ({"mouthSmile": .85, "browOuterUp": .30, "browInnerUp": .20}, {"browInnerUp": .45, "browOuterUp": .70, "mouthSmile": .15}, 4.0, 17),
 "angry":    ({"browDown": .75, "mouthFrown": .35}, {"browDown": .35, "mouthFrown": .1}, 5.5, 9),
 "worried":  ({"browInnerUp": .90, "mouthFrown": .60}, {"browInnerUp": .10, "browOuterUp": .45}, 3.0, 28),
}
PAIRS = ("browOuterUp", "browDown", "mouthSmile", "mouthFrown")
HZ = 200


def voice(path):
    w = wave.open(path); sr = w.getframerate(); a = np.frombuffer(w.readframes(w.getnframes()), np.int16) / 32768
    n = int(len(a) / sr * HZ) + 1; win = int(.04 * sr); loud, pitch = np.zeros(n), np.full(n, np.nan)
    for i in range(n):
        c = int(i / HZ * sr); s = a[max(0, c - win // 2):c + win // 2]
        if len(s) < win: continue
        loud[i] = np.sqrt((s ** 2).mean())
        if loud[i] > .01 and i % 2 == 0:
            s = s - s.mean(); r = np.fft.irfft(np.abs(np.fft.rfft(s, 2 * win)) ** 2)[:win]; lo, hi = sr // 320, sr // 70; k = lo + int(r[lo:hi].argmax())
            if r[k] > .45 * r[0]: pitch[i] = sr / k
    return len(a) / sr, loud, pitch


def soft(x, sec):
    k = np.hanning(max(3, int(sec * HZ) | 1)); return np.convolve(np.pad(x, len(k) // 2, "edge"), k / k.sum(), "valid")


def act(path, cues, mood="neutral", fps=24):
    dur, loud, pitch = voice(path); n = len(loud); T = np.arange(n) / HZ
    rest, beat, size, rate = MOODS[mood]; cues = json.load(open(cues))["mouthCues"]
    talk = soft((loud > .12 * np.percentile(loud, 95)).astype(float), .12)
    # stress: louder and higher than the words around it
    ok = ~np.isnan(pitch); lp = np.interp(T, T[ok], 12 * np.log2(pitch[ok])); lp = soft(lp, .12)
    db = soft(20 * np.log10(np.maximum(loud, 1e-3)), .12)
    score = (db - soft(db, 1.2)) / 6 + (lp - soft(lp, 1.6)) / 3; score = np.where(talk > .5, score, -9)
    peaks = [i for i in range(1, n - 1) if score[i] >= score[i - 1] and score[i] > score[i + 1] and score[i] > .25]
    beats = []
    for i in sorted(peaks, key=lambda i: -score[i]):
        if all(abs(T[i] - t) > .5 for t, _ in beats): beats.append((float(T[i]), float(score[i])))
    top = max(1, len(beats) - 1)  # only the strongest words get the full move, else he nods at everything
    beats = sorted((t, round(1 - .85 * (r / top) ** .7, 2)) for r, (t, _) in enumerate(beats))
    bump = lambda t, up, hold, down: np.clip(np.minimum((T - t + up) / up, 1 - (T - t - hold) / down), 0, 1)
    ease = lambda b: b * b * (3 - 2 * b)
    rng = np.random.default_rng(zlib.crc32(open(path, "rb").read()))
    # mouth
    names = sorted({m for v in SHAPES.values() for m in v}); raw = np.zeros((n, len(names))); peak = np.percentile(loud, 90)
    for c in cues:
        m = (T >= c["start"] - .03) & (T < c["end"] - .03); v = SHAPES[c["value"]]
        L = .70 + .45 * min(1, float(np.interp((c["start"] + c["end"]) / 2, T, soft(loud, .1))) / peak)
        for j, k in enumerate(names): raw[m, j] = v.get(k, 0) * (L if k == "jawOpen" else 1)
    W = {k: soft(raw[:, j], .085) for j, k in enumerate(names)}
    shut = np.zeros(n)
    for c in cues:  # smoothing must not hold the lips open through an m, b or p
        if c["value"] == "A": shut = np.maximum(shut, ease(bump((c["start"] + c["end"]) / 2 - .02, .055, .02, .055)))
    for k in ("jawOpen", "mouthUpperUp", "mouthStretch"): W[k] = W[k] * (1 - shut)
    # brows and mood
    on = soft((talk > .3).astype(float), .5); pulse = np.zeros(n)
    for t, s in beats: pulse = np.maximum(pulse, s * ease(bump(t, .16, .10, .34)))
    for k in {*rest, *beat}: W[k] = np.clip(rest.get(k, 0) * (.8 + .2 * on) + beat.get(k, 0) * pulse, 0, 1)
    round_ = W["mouthPucker"]
    for k in ("mouthSmile", "mouthFrown"):
        if k in W: W[k] = W[k] * (1 - .65 * np.clip(round_, 0, 1)) * (1 - .3 * shut)
    # blinks: 70 ms down, 140 ms up; mostly where the voice pauses
    t, blinks = float(rng.uniform(.5, 1.6)), []
    pauses = [float(T[i]) for i in range(1, n) if talk[i] < .5 <= talk[i - 1]]
    while t < dur:
        near = [p for p in pauses if abs(p + .06 - t) < .8 and all(abs(p - b) > .8 for b in blinks)]
        if near: t = max(t if not blinks else blinks[-1] + .8, min(near, key=lambda p: abs(p - t)) + .06)
        blinks.append(t); t += float(np.clip(rng.lognormal(np.log(60 / rate), .45), .9, 7))
    lid = np.zeros(n)
    for b in blinks: lid = np.maximum(lid, bump(b, .08, .035, .15))
    W["eyeBlinkLeft"] = lid; W["eyeBlinkRight"] = np.interp(T - .008, T, lid)
    # head: down on the stressed word after a small lift, over a slow drift that never repeats
    nod = np.zeros(n)
    for t, s in beats: nod += s ** 1.3 * size * (ease(bump(t + .06, .17, .02, .38)) - .35 * ease(bump(t - .20, .16, .0, .15)))
    drift = lambda a, sec: a * (lambda q: q / max(1e-6, np.abs(q).max()))(soft(rng.normal(size=n), sec) - 0)
    lean = {"angry": 3.5, "friendly": -1, "worried": 1.5}.get(mood, 0)
    turn, tilt = drift(4.5, 1.3), drift(2.2, 1.6)
    side = 1.0
    for t, s in beats: turn += side * 1.6 * s * ease(bump(t, .22, .1, .5)); side = -side
    if mood == "angry": turn *= .5; tilt *= .5
    if mood == "friendly": tilt += 2.5 * soft(ease(np.clip(T / .8, 0, 1)), .3)
    nod = nod + drift(1.2, .9) + lean
    head = np.stack([soft(q, .09) for q in (nod, turn, tilt)], 1)
    for k in PAIRS:
        if k in W: a = W.pop(k); W[k + "Left"] = a; W[k + "Right"] = np.interp(T - .012, T, a) * .93
    N = int(dur * fps) + 1; F = np.arange(N) / fps
    out = [dict(zip(W, map(float, r))) for r in np.stack([np.interp(F, T, W[k]) for k in W], 1)]
    ang = [tuple(float(np.interp(f, T, head[:, j])) for j in range(3)) for f in F]
    jaw = W["jawOpen"]; closed = [float(np.interp((c["start"] + c["end"]) / 2 - .02, T, jaw)) for c in cues if c["value"] == "A"]
    old = soft(raw[:, names.index("jawOpen")], .085); was = [float(np.interp((c["start"] + c["end"]) / 2 - .02, T, old)) for c in cues if c["value"] == "A"]
    m = talk > .5; lag = max(range(-30, 31), key=lambda q: np.corrcoef(np.roll(soft(loud, .085), q)[40:-40], jaw[40:-40])[0, 1]) * 1000 // HZ
    return out, ang, {"seconds": round(dur, 2), "beats": [(round(t, 2), round(s, 2)) for t, s in beats], "blinks": [round(b, 2) for b in blinks],
        "lips_shut_on_mbp": f"{sum(c < .08 for c in closed)} of {len(closed)} (before: {sum(c < .08 for c in was)})", "mouth_after_voice_ms": lag,
        "head_deg_per_s": round(float(np.abs(np.diff(head, axis=0)).max() * HZ), 0), "nod_range": [round(float(head[:, 0].min()), 1), round(float(head[:, 0].max()), 1)]}


if __name__ == "__main__":
    print(sys.argv[3], json.dumps(act(*sys.argv[1:4])[2]))
