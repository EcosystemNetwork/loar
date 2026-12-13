# Equipment, skeleton, and factory backlog (draft)

**Status:** draft for review by the universe owner and 3D Factoryline. Nothing here is built yet. It answers must-haves #1 (backlog) and #2 (equipment spec), and nice-to-haves #6 (rig bones), #8 (factory status) and #9 (backlog webhook) in 3D Factoryline's handoff (`TheMasterClaw/3D-Factoryline-`, `docs/LOAR_HANDOFF.md`).

Greenwood (`0xe9195753dbf2933d6fd2f71227f900af914428dd`) is the first universe this applies to, so the examples use it. The fields are generic and any universe can use them.

## The rule that changes the backlog

**An empty `equipment` list is not a job.** Greenwood outlaws mint bare on purpose: base body, linen smallclothes, no gear. Players earn gear in the game ([Greenwood bible](universes/greenwood/BIBLE.md), intro and §5.1). A character becomes an equip job only when its `equipment` list names an item that hasn't been fitted to it yet. If the backlog is guessed from empty fields, all 101 outlaws show up as needing gear, which is exactly what went wrong in the handoff.

## 1. Skeleton

Every Greenwood body shares one skeleton: the Tripo biped rig, 41 joints, no finger bones. We name it `tripo-biped-41`. The joint names below come from a published rigged model (`gw-char-001-archer-f`):

```
Root Hip Pelvis Waist Spine01 Spine02 NeckTwist01 NeckTwist02 Head
L_Clavicle L_Upperarm L_UpperarmTwist01 L_UpperarmTwist02 L_Forearm L_ForearmTwist01 L_ForearmTwist02 L_Hand
R_Clavicle R_Upperarm R_UpperarmTwist01 R_UpperarmTwist02 R_Forearm R_ForearmTwist01 R_ForearmTwist02 R_Hand
L_Thigh L_ThighTwist01 L_ThighTwist02 L_Calf L_CalfTwist01 L_CalfTwist02 L_Foot L_ToeBase
R_Thigh R_ThighTwist01 R_ThighTwist02 R_Calf R_CalfTwist01 R_CalfTwist02 R_Foot R_ToeBase
```

The rig step already writes `metadata.puppet.rigType` (`biped`) and `metadata.puppet.rigSpec` (`tripo`). We add one field:

```jsonc
"puppet": {
  "riggedModelUrl": "https://…/rigged.glb",
  "rigType": "biped",
  "rigSpec": "tripo",
  "skeleton": "tripo-biped-41"        // new: names a bone list LOAR publishes once
}
```

The manifest gets `model.skeleton` (the id), and the API gets `GET /v1/skeletons/{id}`, which returns `{ id, bones[], parents{}, upAxis, forward, unit }`. The bone list is published once per skeleton, not copied onto 101 entities. A fit check can then compare bone names without guessing. A model whose joints don't match its declared skeleton fails the fit check.

## 2. Slots

These are the slots from [BIBLE §5.5](universes/greenwood/BIBLE.md), plus `ranged`, which the dressing prototype already uses for bows and crossbows. `prop` is in the item catalog but isn't a slot: props are world objects and are never equipped.

| Slot        | Fit     | Mount bone (stowed)     | Mount bone (held) | Notes                                                      |
| ----------- | ------- | ----------------------- | ----------------- | ---------------------------------------------------------- |
| `head`      | skinned | `Head`                  | —                 | Hoods and coifs reach the shoulders, so they're skinned    |
| `torso`     | skinned | —                       | —                 | Tabards: the hanging part gets spring bones from `Spine01` |
| `arms`      | skinned | —                       | —                 |                                                            |
| `hands`     | skinned | —                       | —                 | No finger bones: gloves follow `*_Hand`                    |
| `legs`      | skinned | —                       | —                 |                                                            |
| `feet`      | skinned | —                       | —                 | One model, mirrored for the left foot                      |
| `back`      | skinned | —                       | —                 | Capes: spring bones from `Spine02`                         |
| `quiver`    | rigid   | `Pelvis` (left hip)     | —                 |                                                            |
| `main_hand` | rigid   | `Pelvis` (right hip)    | `R_Hand`          |                                                            |
| `off_hand`  | rigid   | `Spine02` (on the back) | `L_Hand`          | Shields                                                    |
| `ranged`    | rigid   | `Spine02` (across back) | `L_Hand`          | **New slot:** needs adding to the bible                    |

- **Skinned** gear is weighted to the skeleton and deforms with the body. It has no mount bone.
- **Rigid** gear is a stiff object parented to one bone, using an offset in that bone's space.
- The stowed bones match what `scripts/greenwood-models/dress.py` does today.

## 3. Item spec (things)

Item entities already carry `metadata.greenwood.slot`, but the manifest drops nested objects, so API clients can't see it. We add a generic `metadata.gear` block. The manifest returns it as `gear` on the entity.

```jsonc
"gear": {
  "slot": "main_hand",
  "fit": "rigid",                         // "rigid" | "skinned"
  "skeleton": "tripo-biped-41",
  "bodyTypes": ["any"],                   // or e.g. ["brawler"]; see below
  "mounts": {
    "stowed": { "bone": "Pelvis", "position": [0.12, -0.03, 0.02], "rotation": [0, 0, 0, 1], "scale": 1.0 },
    "held":   { "bone": "R_Hand", "position": [0, 0, 0],          "rotation": [0, 0, 0, 1], "scale": 1.0 }
  },
  "grip": [0, -0.18, 0]                   // rigid only: the point in the model that sits in the hand
}
```

- `position` is in metres in the bone's local space, and `rotation` is a quaternion `[x, y, z, w]`. `scale` multiplies the model as authored.
- `skinned` gear has no `mounts`. Its GLB must be skinned to the named skeleton.
- `bodyTypes`: the bible says each piece of armour is authored once per body type. Skinned gear therefore lists the one body type it was made for, and each variant is its own entity, linked by a new `variantOf` field. Rigid gear (weapons, quivers) can usually be `["any"]`.
- Mounts are defaults. Because Tripo bodies differ, a fit check may adjust them per character (see §4).

## 4. Equipment on a character (people)

```jsonc
"equipment": [
  {
    "itemEntityId": "ent_…",              // the thing
    "slot": "main_hand",
    "state": "stowed",                    // "stowed" | "held"; rigid gear only
    "fittedModelUrl": "https://…/fitted.glb",   // null until fitted to this body
    "mount": { "bone": "Pelvis", "position": […], "rotation": […], "scale": 1.0 },  // optional per-character override
    "fit": { "status": "pass", "checkedAt": "2026-12-13T…", "reportUrl": "https://…" }   // null until checked
  }
]
```

- There's at most one entry per slot.
- `fittedModelUrl` is the item fitted to this particular body. For skinned gear, that's the reshaped mesh the dressing step makes. Rigid gear may leave it null and use the item's own model plus `mount`.
- `metadata.puppet.dressedModelUrl` (optional) is the whole character dressed in one GLB, for viewers that want a single file.
- `equipment` is canon: only the owner sets it, in the app or by approving a submission. A factory sends `fittedModelUrl`, `mount` and `fit` back through submissions (see §6).

## 5. Backlog

```
GET /v1/universes/{id}/factory-backlog?missing=rig,equip&kinds=person
```

Scope: `universes.read`, with asset access (same rule as the manifest).

```jsonc
{
  "universeId": "0xe919…",
  "version": "…", // the manifest version this was built from; use with If-None-Match
  "jobs": [
    {
      "entityId": "ent_…",
      "kind": "person",
      "name": "Wren Ashby",
      "missing": ["reference", "model", "rig"],
      "model": null, // the manifest's model block, when there is one
      "skeleton": null,
      "equip": [], // for "equip": the equipment entries that still need fitting
      "factory": null, // metadata.factory, if a factory already reported on it
    },
  ],
}
```

What each `missing` value means. It's decided on the server from stored fields, never guessed from an empty list:

| `missing`   | Applies to              | Meaning                                                                                                                   |
| ----------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `reference` | person, creature        | No portrait and no `character` reference sheet. Generation should start here.                                             |
| `model`     | person, creature, thing | No model at all.                                                                                                          |
| `rig`       | person, creature        | Has a model, but no `riggedModelUrl`.                                                                                     |
| `skeleton`  | person, creature        | Rigged, but no declared `skeleton`, so it can't be fit-checked.                                                           |
| `gear`      | thing in a slot         | Has a model, but no `gear` block (no slot, fit or mount yet).                                                             |
| `equip`     | person                  | Has at least one `equipment` entry whose `fittedModelUrl` is null (for skinned gear), or whose `fit.status` isn't `pass`. |

We left out `texture`. Nothing stored today says a model is untextured, so we would have to guess. We'll add it if the factory needs it and we can detect it reliably.

The backlog is computed from the same snapshot as the manifest and returned whole, with no paging, like the manifest. On Greenwood today it would list the 6 lore leads (`reference`, `model`, `rig`), the 101 outlaws (`skeleton` only, until the skeleton id is backfilled), and the item entities that have no `gear` block. No outlaw would get `equip` until the owner gives it equipment.

## 6. Writing results back

This uses the existing submissions flow. Nothing reaches canon until the owner approves it. Two new kinds:

| `kind` | Body                                                                                                                        | On approval                                                          |
| ------ | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `rig`  | `entityId`, `url` (rigged GLB), `skeleton`                                                                                  | Sets `puppet.riggedModelUrl` and `puppet.skeleton`                   |
| `fit`  | `entityId` (the character), `itemEntityId`, `url` (fitted GLB, optional for rigid), `mount`, `report` `{status, reportUrl}` | Updates that `equipment` entry's `fittedModelUrl`, `mount` and `fit` |

`model` submissions keep working as they do now. Poll `GET …/submissions/{id}`, or subscribe to `submission.reviewed`.

## 7. Factory status on the entity

Written by LOAR when a submission from a factory is approved, and shown in the manifest as `factory`:

```jsonc
"factory": { "stage": "fit", "status": "approved", "submissionId": "…", "reportUrl": "https://…", "updatedAt": "…" }
```

`sandboxId` from the handoff is left out: LOAR has no meaning for it. A factory can put its own ids in `reportUrl` or in the submission `notes`.

## 8. Webhook

The new event `factory.job.ready` can be subscribed to by anyone with asset access. It's sent when an entity gains a `missing` value it didn't have before: a new entity, or new equipment added by the owner.

```jsonc
"data": { "universeId": "0xe919…", "entityId": "ent_…", "missing": ["equip"], "version": "…" }
```

It uses the same signing, retries and auto-disable rules as the other webhooks.

## Open questions

1. **`ranged` slot.** Adopt it and add it to the bible? The other option is folding bows into `off_hand`. Bows and shields can't share a slot if a character carries both.
2. **Per-body-type gear.** Should one item entity per body type (`variantOf`) be the default for skinned armour? The other option is one entity with `fittedModelUrl` per character only. Variants match the bible; per-character fitting matches what Tripo bodies need until the canonical base meshes exist (BIBLE §6).
3. **Who sets `equipment`.** Only the owner, or can a factory propose a loadout in a submission?
4. **Publish the rest of the catalog.** 10 of the 100 catalog items are live as things. The other 90 (and the `gear` blocks for all of them) would need publishing before a factory has anything to fit.

## Build order once agreed

1. `gear`, `equipment`, `factory`, and `model.skeleton` in the manifest. Backfill `skeleton: "tripo-biped-41"` on the 101 rigged outlaws, and `gear` from the catalog onto Greenwood things. Add `GET /v1/skeletons/{id}`.
2. `GET …/factory-backlog`.
3. `rig` and `fit` submission kinds, and the `factory` status block.
4. The `factory.job.ready` webhook.
