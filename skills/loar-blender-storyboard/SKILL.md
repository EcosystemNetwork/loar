---
name: loar-blender-storyboard
description: Use when the user wants a 3D storyboard, previs, shot list with pictures, animatic, or a staged Blender scene from a story, script page or dream (phrases like "storyboard this in 3D", "block out this scene", "previs", "show me the shots", "make a Blender scene of"). Builds real 3D sets, posed characters and cameras in Blender and renders one panel per shot, plus an editable .blend. Runs locally with no credits. Do NOT use for finished AI video or images (use `loar-video`), for realistic likenesses, or for modelling a single detailed asset.
version: 0.1.0
---

# LOAR Blender storyboard

Turn a scene into 3D storyboard panels. You write a JSON spec (cast, set, shots); the script builds it in Blender, places the cameras and renders it. You never write Blender code.

Read [SPEC.md](SPEC.md) before writing a spec. Two full examples are in `examples/`.

## Set up (once)

```bash
pip install -r scripts/requirements.txt   # bpy (Blender as a Python module) and Pillow
```

`bpy` wheels are tied to one Python version: bpy 5.3 needs Python 3.13. If pip finds no matching version, use that Python. No GPU or Blender install is needed. With an NVIDIA card, add `--device gpu` to render on it.

## Steps

1. **Break the scene into shots.** Use the user's own story, lines and character names. If they gave only a premise, 4 to 8 shots is a good length. Fill small gaps yourself and say what you assumed. Do not ask about them first.
2. **Write the spec** to `scene.json` following SPEC.md, then check it. All problems are listed at once:
   ```bash
   python3 scripts/storyboard.py scene.json --check
   ```
3. **Draft.** About 10 seconds a panel on two CPU cores:
   ```bash
   python3 scripts/storyboard.py scene.json --out board --samples 6
   ```
4. **Look at `board/storyboard.png`** and compare every panel with its description. Common fixes:

   | Problem                             | Fix                                     |
   | ----------------------------------- | --------------------------------------- |
   | Subject hidden or cut off           | set `azimuth`, or move the prop         |
   | People overlapping or too far apart | change `position`                       |
   | Someone looks the wrong way         | set `facing` to an id                   |
   | Empty or repetitive panels          | change `framing`, `angle` or `subjects` |

   Re-render single shots with `--shots 2,5`. The sheet then holds only those shots.

5. **Final render** at the default quality, about 35 seconds a panel on two cores. Add `--animatic` if the user wants to judge timing (needs ffmpeg, and can take several minutes).

## What you get in `--out`

| File               | Use                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `storyboard.png`   | contact sheet with shot notes and dialogue                                                                                      |
| `shot_01.png`, ... | one panel per shot                                                                                                              |
| `scene.blend`      | the whole scene: one camera per shot, bound to timeline markers. Opens in the Blender version named in `manifest.json` or newer |
| `animatic.mp4`     | low-res moving version, only with `--animatic`                                                                                  |
| `manifest.json`    | frames, lenses, and notes on any camera that had to move                                                                        |

## With the rest of LOAR

Panels make good start frames for `loar_generate_video` in `image_to_video` mode, because the composition is already right. That costs credits: follow the credit and confirmation rules in the `loar-video` skill. Creators can also make these boards on the site at https://loar.fun/storyboard.

## Limits

- Characters are stylised mannequins. Do not promise a likeness of a real person or a recognisable copyrighted character.
- Tell the user when something is a stand-in (a box for a piano, say).
