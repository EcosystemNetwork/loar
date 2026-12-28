# Game-prep runbook: cleaning and preparing generated models for games

How raw Tripo models become engine-ready assets, and how to run it on larger batches.
The pipeline is the same for 10 assets or 10,000. It runs locally in Blender, so it spends no credits.

- `gameprep.py`: prepares one asset (Blender, headless)
- `gameprep_all.py`: specs, parallel runs, `manifest.json`
- Output: `assets/greenwood/game/` (see the `README.md` there for the engine-side conventions)

## 1. What the raw models look like

Tripo v3 output is not usable in a game as it comes:

| Raw (Tripo)                           | Problem in a game                                                   |
| ------------------------------------- | ------------------------------------------------------------------- |
| Normalised to a 1-unit box            | A dagger and a cart are the same size; characters are 1 m tall      |
| Faces +X                              | glTF, three.js, Godot expect +Z forward; equipment ends up sideways |
| Items pivot at bbox centre            | Props float or sink when placed on the ground                       |
| ~30k triangles, one LOD               | Too heavy for crowds and inventories, no distance fallback          |
| 3 × 4096² textures, normal map as PNG | 7–14 MB per model; 100 characters ≈ 1 GB of VRAM                    |
| Duplicate vertices along UV seams     | Wasted vertices, cracks after decimation                            |
| No collision, no icon, no metadata    | Each engine integration has to work these out by hand               |

## 2. What the pipeline does, in order

Per asset (`gameprep.py`):

1. **Import** the source GLB: `rigged.glb` for characters, `model.glb` for items. Keep only the largest mesh. The glTF importer adds a small bone-display mesh on rigs, which must not be exported.
2. **Orient**: rotate −90° about up, so the asset faces +Z (glTF), with the character's left on +X.
3. **Scale** to real metres. Characters use their height (`HEIGHT` table, by archetype and sex); items use their longest dimension (`SIZE` table, by catalog name).
4. **Pivot**: characters go to the floor between the feet; world props to bottom centre; hand items and wearables to bbox centre.
5. **Bake transforms**: apply the transforms to the armature first, then to the skinned mesh, so the export carries no stray scale or rotation.
6. **Clean**: merge vertices closer than 0.01 mm, which closes Tripo's split UV seams before decimation.
7. **Grip socket** (hand items): slice the mesh into 40 bins along its long axis and measure each bin's width; the wider end is the head. Haft weapons put the grip at a fraction `t` from the butt (`GRIP` table: maces 0.2, spears 0.35, staff and bows 0.5, crossbow 0.3). Daggers put it on the shorter side of the guard (the widest slice). Shields put it at the centre of the back face. The socket is an empty named `SOCKET_grip`, whose +Y (glTF) points at the head. It is exported in every GLB and parented to LOD0 in the FBX, where Unreal reads it as a socket.
8. **LODs**: collapse-decimate to the triangle budgets. The Decimate modifier is moved to the top of the stack, above the Armature, so skin weights are kept and interpolated.
9. **Textures**: each LOD gets its own material, with textures resized to that LOD's size.
10. **Collision** (items): world props get a convex hull of LOD2, capped at about 255 faces. Hand items and wearables get a box. The collider is named `UCX_<id>_LOD0` (Unreal convention).
11. **Export**
    - portable GLB per LOD: JPEG textures, no compression extensions
    - web GLB per LOD: Draco plus WebP
    - one FBX with all LODs, the rig and the collider, with the 2K/1K textures written to `textures/` (Color and ORM as JPEG, the normal map as PNG, because JPEG artifacts distort lighting on normals)
12. **Icon**: a 512 px transparent orthographic render from 3/4 view, front-right-above (EEVEE).
13. **stats.json**: the measured result of the run, not the intended one: triangles per LOD, bbox in metres, file sizes, bone list.

### Batch results (2026-12-14)

111 assets (101 characters, 10 items), 5 jobs: 4 min 32 s, 0 failures, 722 MB.

Over the batch (`gameprep_all.py`): build a `spec.json` per asset, run Blender processes in parallel, then write `manifest.json` from the stats. The manifest includes:

- the Unity Humanoid bone map
- the attach bone for each slot
- each item's inventory footprint on the 10×4 grid, at 25 cm per cell

### Budgets

| Kind                            | LOD0               | LOD1      | LOD2     |
| ------------------------------- | ------------------ | --------- | -------- |
| Character                       | 20k tris / 2048 px | 8k / 1024 | 3k / 512 |
| Weapons, wearables, small props | 8k / 1024          | 3k / 512  | 1k / 256 |
| Large props (≥ 1.5 m)           | 15k / 2048         | 6k / 1024 | 2k / 512 |

Change them in `char_spec()` / `item_spec()`. Rerun with `--force`.

### Results on the first samples

|                      | Source           | Portable LOD0 | Web LOD0 |
| -------------------- | ---------------- | ------------- | -------- |
| Character (archer f) | 9.1 MB, 30k tris | 1.4 MB, 20k   | 0.43 MB  |
| Dagger               | 7.3 MB           | 0.42 MB       | 0.14 MB  |

## 3. Running it

```bash
cd scripts/greenwood-models
python3 gameprep_all.py --only gw-char-001-archer-f,gw-018-dagger   # sample first
python3 gameprep_all.py --jobs 5                                      # everything not yet done
python3 gameprep_all.py --force --jobs 5                              # redo everything
```

- Finished assets (those with a `stats.json`) are skipped, so an interrupted run can be resumed by running the same command again.
- Each asset writes `blender.log` into its own output folder. A failure prints the last part of the error and the batch carries on.
- `LOAR_ROOT` overrides the repo path. Requires Blender ≥ 5.x on `PATH`.

### Working without local copies

LOAR is the store for models; this repo keeps only scripts, catalogs and previews. Pull sources into a temp dir, work there, publish, then delete it:

```bash
npx tsx scripts/greenwood-models/fetch-sources.ts /tmp/gw --only=gw-018-dagger        # checks each sha256
LOAR_ROOT=/tmp/gw python3 scripts/greenwood-models/gameprep_all.py
LOAR_ROOT=/tmp/gw npx tsx scripts/greenwood-models/publish-game-assets.ts --live --commit --only=gw-018-dagger
npx tsx scripts/greenwood-models/verify-storage.ts /tmp/gw/assets/greenwood           # before deleting anything
```

Run a partial publish only with a full manifest: `publish-game-assets.ts` rewrites the universe manifest from the local `manifest.json`. After a partial fetch, download the live one from `gameAssets.manifestUrl` instead of replacing it. `LOAR_ENV` points at the `.env` when running from a worktree.

## 4. Adding new assets or a new universe

1. **Items**: add the name to `SIZE` (longest dimension in metres). If the item is carryable, add it to `CARRYABLE_PROPS` so it gets an inventory footprint. An item missing from `SIZE` fails with a `KeyError` on purpose: an asset should never ship at a guessed scale.
2. **Characters**: add the archetype to `HEIGHT` as (male, female) metres. The archetype and sex are read from the id: `gw-char-NNN-<archetype>-<m|f>`.
3. **New slots**: add the slot to `SLOT_BONE`.
4. **Another universe**: the paths `GW` / `GAME` and the id parsing are the only Greenwood-specific parts. Copy the tables, or move them into a per-universe JSON file.
5. **Source orientation**: this assumes the Tripo convention, facing +X. A source from another generator needs its own rotation; check it with the front render in §5 before running the batch.

## 5. QA checklist (sample before every batch)

Check these on 3–5 assets, including at least one body type the code was not tuned on:

- [ ] **Front render** next to a 1.8 m pole: the character faces the camera and the scale looks right. Run `blender -b -P gameprep_verify.py -- out.png a.glb b.glb ...`.
- [ ] **Skinning**: pose `L_Upperarm` and `R_Calf` on LOD0 and LOD2. The mesh should follow, with no spikes.
- [ ] **Left/right**: the `L_Hand` bone sits at +X.
- [ ] **FBX re-import**: the objects are named `<id>_LOD0..2` with no `.001` suffix, `UCX_` is present on items, and textures are linked.
- [ ] **Grips**: hand items carry a `SOCKET_grip` node in the GLB, the socket lies on the handle, and its +Y points at the head (blade, mace head, prod).
- [ ] **Icons**: no clipping at the frame edge, and the transparency is correct.
- [ ] **`stats.json`**: LOD triangle counts are within budget, and the bbox size matches the spec.
- [ ] Open one portable GLB in an engine or viewer (Godot, gltf-viewer, three.js) before calling the batch done.

## 6. Scaling to larger numbers

- **Time**: about 15–20 s of Blender time per asset. With 5 jobs, 100 assets take about 5–7 minutes, and 10,000 take about 8–10 hours on one machine. Characters are the slowest step, because of the decimation and the 2K resizes.
- **Memory**: each Blender job peaks at about 1–1.5 GB with 4K source textures. Set `--jobs` to RAM ÷ 1.5 GB, and no more than the number of CPU cores.
- **Disk**: about 7 MB of output per character and 2–3 MB per item, across every format: the 111-asset Greenwood run is 722 MB. Writing the FBX textures as PNG would double that. Keep the sources; outputs can always be rebuilt.
- **Horizontal scaling**: every asset is independent. Split the id list across machines with `--only`, then run `gameprep_all.py` once more with no ids to rebuild the manifest. The manifest is written only from `stats.json` files.
- **Idempotent**: specs are deterministic and outputs are overwritten in place. Old texture files with other names are not deleted, so clean a folder before rerunning it if its naming has changed.

## 7. Dressed characters

`dress.py` output is about 300k triangles, 12 draw calls and 10 texture sets per character. `gameprep_dressed.py` turns it into one skinned mesh with one material:

```bash
python3 gameprep_dressed_all.py --only gw-char-001-archer-f   # sample
python3 gameprep_dressed_all.py --jobs 2                       # all; add --force to redo
```

Output: `assets/greenwood/game/dressed/<id>/` plus its own `dressed/manifest.json`. The files match the bare assets (GLB, web GLB and FBX, 3 LODs), except that there is no icon.

1. Bake the "Dressed" shape key and delete the skin hidden under clothes.
2. Skin rigid gear (weapons, quiver) to its `Gear_*` bone or body bone with weight 1.
3. Remove the headgear's inner lining on the crown, where fitting pushes it out through the shell, and pull the skull inside.
4. Scale by the full body, so the bones line up exactly with the bare asset and clips work on both.
5. Decimate each part to its own budget (`BUDGET`): about 43k / 16k / 6.5k in total.
6. Pack all textures into one 4096 / 2048 / 1024 atlas. The body gets a quarter of it, and up to 12 other texture sets get a sixteenth each. Black cloth background is filled first, or it shows at UV seams.

The gear is baked into the mesh, so it cannot be swapped at runtime. For swappable equipment, use the bare body with the separate items. `Gear_*` and `Cloth_*` bones are extra to the 41-bone skeleton; `Cloth_*` can drive cloth sway.

`gameprep_dressed.py` also solves the trouser weights around the crotch again (`crotch_weights.py`), so the cloth bends there instead of stretching into a flat web between the thighs. This needs robust-weight-transfer 1.2.0 (github.com/sentfromspacevr/robust-weight-transfer, GPL-3, not part of this repo). Unzip its release and point to it:

```bash
export RWT_DIR=/path/to/robust_weight_transfer
blender -b --factory-startup --python stretch_check.py -- out.json <id>_dressed_LOD0.glb   # stretch in 8 poses, no pictures
```

Aim for a `p999` of at most 3 in the leg poses. The deep crouch of the heaviest bodies is higher (3.7 on `gw-char-007-friar-m`).

How `dress.py` keeps the legs and shirt clean in motion (checked with either leg raised, a stride and a crouch):

- Trousers are cut from their own hull with a slot between the legs (`part_legs`). Touching thighs are one solid in the body, and the cloth used to web across them and tear.
- Below the crotch each trouser leg follows only its own leg's bones (`own_leg_weights`).
- The shirt hem is cut level, and its tail copies the trousers' weights (`follow_layer`), so the two layers never cross.

## 8. Known limits

- **Grip sockets** are estimated from shape. Check each new weapon type with a render, as in §5. A new main-hand stem without a `GRIP` entry stops with a `KeyError`. Wearables have no socket; they are fitted per body by `dress.py`.
- **Animations**: none are published. The rigs are bind-pose A-pose only. Clips made from motion capture (`mocap.py`) are in review. `publish-game-assets.ts --dressed` uploads `<id>_dressed_anims.glb` if it is in the character's folder, so keep unapproved clips out of it when publishing.
- **Boot soles**: the feet of the bare body stand on the floor, so boots reach below it in the bind pose. Clips from `mocap.py` lift the body to compensate. Without a clip, raise the character in the engine by the lowest Y of its LOD0 mesh. Moving the mesh itself would break the bone match with the bare body.
- **FBX ORM**: FBX has no slot for the packed ORM map. `textures/<id>_ORM.jpg` ships beside the FBX and is wired up in the engine.
- **Item coverage**: only 10 of the 100 catalog items are generated. Run `generate.py` first; `gw-058-half-cape` needs a rerun.
- **Decimation**: collapse decimation can soften thin parts such as bowstrings and fingers on LOD2. Check them in QA.

## Free one-off animations

Attacks, gestures and other single moves from the CMU motion capture library. No GPU, no account, no cost: Python with numpy, and Blender.

```bash
python3 mocap_moves.py <work>/moves                    # downloads the takes, writes one .npz per move
blender -b --factory-startup --python motion_gen.py -- <id>_LOD0.glb <id>_moves.glb sword=<work>/moves/sword.npz talk=<work>/moves/talk.npz
blender -b --factory-startup --python motion_view.py -- <id>_LOD0.glb <id>_moves.glb sword <work>/frames 10   # pictures, on the CPU
```

- **Add a move**: find a take in the [CMU index](https://github.com/una-dinosauria/cmu-mocap/blob/HEAD/cmu-mocap-index-text.txt), add it to `MOVES` with its start and end second. If the script prints a bad-marker warning, choose another take.
- **Check it**: `motion_gen.py` prints foot slide, floor depth and the largest turn per frame. Look at the pictures as well: good numbers do not mean a good clip.
- **Limits**: clips do not loop. The actors mimed their props, so hands are open and weapons need a grip pose. Tried on one bare body (gw-char-008) only, not on dressed characters or inside a game engine.
- **Terms**: the data may be used in commercial products. Do not resell the motion files on their own.

## 9. New assets: drawing first (`pipeline.py`)

Use this for new equipment, props and bodies. `generate.py` (text prompt straight to 3D) stays only for repeating old items.

```bash
export LOAR_ROOT=/path/to/loar TRIPO_API_KEY=tsk_...
python3 pipeline.py run --ids gw-101-laced-jerkin                    # shows the price, spends nothing
python3 pipeline.py run --ids gw-101-laced-jerkin --max-credits 5    # makes the drawing
python3 pipeline.py approve --ids gw-101-laced-jerkin                # after looking at it
python3 gameprep_all.py --only gw-101-laced-jerkin                   # once the model is done
```

Repeat `run` and `approve`: drawing, look, four views, look, then 3D. Designs are in `designs.json`; a new one needs `size_m` and, for a main-hand item, `grip`. You can replace `drawing.png` or a `view-*.png` with your own picture.

| Route      | For                           | Tripo model                                                | Credits, all steps |
| ---------- | ----------------------------- | ---------------------------------------------------------- | ------------------ |
| `detailed` | Armour, belts, detailed props | H3.5, then Retopology v4.0 with new UVs and baked textures | 90                 |
| `soft`     | Cloth and bodies that bend    | P2 at the LOD0 triangle budget                             | 125                |
| `light`    | Small props                   | P1 at the LOD0 triangle budget                             | 65                 |

Prices were read on 2026-12-27 (1 credit = $0.01). If they change, edit `PRICE` and `ROUTES`; the spending cap uses these numbers.

- **Rigging a new body**: `rig.py --v3 --spec tripo` runs Tripo's free check, then rig v3.0. It skips anyone already rigged, because their clothes and clips depend on the old 41-bone skeleton. `dress.py`, `mocap.py` and the humanoid map have not been tried on a v3.0 skeleton.
- **Web files**: `gameprep_all.py` packs characters with Meshopt + KTX2 (`web_pack.mjs`, needs `ktx` 4.4+ on `PATH`). three.js needs `MeshoptDecoder` and `KTX2Loader` for them. Items keep Draco + WebP. The manifest says which in `web_compression`. The character files are a larger download than before (archer LOD0: 1.33 MB, was 0.43 MB) in exchange for less graphics memory.
- **Dressed characters** still use Draco + WebP. Run `node web_pack.mjs in.glb out.glb` on one to convert it.
- **Paid runs so far**: gw-101 to gw-118 (2026-12-27).
- **After the 3D step**, before `gameprep_all.py`: run `python3 material_fix.py cloth|mixed <model.glb>`. It removes metal that Tripo puts on cloth, leather and wood, and makes thin surfaces two-sided (they look like holes otherwise). Check thin parts by eye: the shortbow came back with a broken string. Repairs go into `pipeline/<id>/model-before-material-fix.glb`, because the tool starts from that copy.
- **Starting from existing art**: cut the object out onto plain grey, stand long items upright, and save it as `drawing.png`. Delete any `view-*.png` that contradicts the drawing; two views are enough.
- **Publishing onto pages that already exist**: put the page id in `loar_entity` in `designs.json`, run `attach-models.ts --live --commit`, then `publish-game-assets.ts`. `publish-to-wiki.ts` would make a second page.
