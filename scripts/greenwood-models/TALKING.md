# Talking characters runbook

One command gives every game-ready character a mouth that opens and a talking clip. It uses Blender and a small face finder on this machine: no generation credits, nothing uploaded.

```bash
python3 talk_all.py --only gw-char-010-ranger-m   # sample first
python3 talk_all.py                               # all dressed characters that are new or changed
python3 talk_all.py --set characters --jobs 2     # the bare bodies
```

Run it after `gameprep_dressed_all.py` (or `gameprep_all.py`). From a worktree, set `LOAR_ROOT` to the checkout that holds `assets/`. Needs Blender and `uv`; the first run downloads the face finder (its checksum is verified).

## What it does

1. `talk.py render` takes a front picture of the head.
2. `face_points.py` finds the lips, eyes, nose and chin at three brightness levels, and refuses if they disagree.
3. `talk.py build` cuts the lips apart along that line in LOD0, 1 and 2, adds a dark mouth and upper teeth, and adds the morph target `jawOpen`. Colours come from the character's own texture, so there is still one material.
4. `talk.py clip` makes `talk`, a 6 second loop with nods, weight shifts and hand gestures.
5. `talk.py check` and `pose_check.py` reopen every exported file and test it.

The source models are never changed. Output is in `assets/greenwood/game/<set>-talking/<id>/`: GLB, web GLB and FBX with the same names as before, plus `<name>_talk_anims.glb`. `manifest.json` lists only the characters that passed.

## Checks

| Check                                  | Limit                                  |
| -------------------------------------- | -------------------------------------- |
| Closed face against the original       | 1.5 mm                                 |
| Mouth opening                          | 0.7 to 1.8 times the plan              |
| Faces turned inside out                | 6                                      |
| Anything hanging across the open mouth | 0                                      |
| Movement above the mouth               | 1 mm                                   |
| `jawOpen` named, one material          | every GLB                              |
| Clip                                   | loop closes, feet do not slide or sink |

Numbers do not judge looks. Look at `assets/greenwood/talk-check/<set>/<id>/LOD0_front_10.jpg` and `pose/talk_*_34.jpg` before you ship a batch.

## When a face fails

Open `face.png` and `face.json` in the character's check folder. Correct the points (metres; `line` runs along the lips from left to right), add `"manual": true`, and run the command again. Masks, helmets that cover the mouth and animal heads will need this or will not work.

## In a game

LOAR's NPC kits look for `jawOpen` by default and open it with the loudness of the voice. In Unity and Godot, also assign the face mesh on the NPC component. In Unity, turn on "Import BlendShapes"; in Unreal, turn on "Import Morph Targets". Play `talk` while the voice plays and `idle` otherwise, with a 0.2 to 0.3 second crossfade.

Not included: blinking, and separate mouth shapes for sounds.
