# Equipment, inventory, skeleton, and factory backlog (draft)

**Status:** draft for review by the universe owner and 3D Factoryline. Nothing here is built yet. It answers must-haves #1 (backlog) and #2 (equipment spec), and nice-to-haves #6 (rig bones), #8 (factory status) and #9 (backlog webhook) in 3D Factoryline's handoff (`TheMasterClaw/3D-Factoryline-`, `docs/LOAR_HANDOFF.md`).

Greenwood (`0xe9195753dbf2933d6fd2f71227f900af914428dd`) is the first universe this applies to, so the examples use it. The fields are generic and any universe can use them.

## The rule that changes the backlog

**An empty `equipment` list is not a job.** Greenwood outlaws mint bare on purpose: base body, linen smallclothes, no gear. Players earn gear in the game ([Greenwood bible](universes/greenwood/BIBLE.md), intro and §5.1). Gear isn't fitted per character at all: each item is fitted once per body type, and any character of that body type can then wear it (see §4). So fitting jobs belong to items, not characters. If the backlog is guessed from empty fields, all 101 outlaws show up as needing gear, which is exactly what went wrong in the handoff.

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
  "size": [1, 3],                         // grid footprint in cells: [width, height]
  "iconUrl": "https://…/icon.png",        // inventory icon; defaults to the entity's imageUrl
  "bodyTypes": ["any"],                   // body types it may be worn by, e.g. ["brawler-m", "brawler-f"]
  "mounts": {                             // rigid only
    "stowed": { "bone": "Pelvis", "position": [0.12, -0.03, 0.02], "rotation": [0, 0, 0, 1], "scale": 1.0 },
    "held":   { "bone": "R_Hand", "position": [0, 0, 0],          "rotation": [0, 0, 0, 1], "scale": 1.0 },
    "byBodyType": { "brawler-m": { "stowed": { "bone": "Pelvis", "position": [0.15, -0.03, 0.03], "rotation": [0, 0, 0, 1], "scale": 1.1 } } }
  },
  "grip": [0, -0.18, 0],                  // rigid only: the point in the model that sits in the hand
  "fits": { "archer-f": { "status": "pass", "fittedModelUrl": "https://…", "checkedAt": "…", "reportUrl": "https://…" } }
}
```

- `position` is in metres in the bone's local space, and `rotation` is a quaternion `[x, y, z, w]`. `scale` multiplies the model as authored.
- Body types are the bible's 10 base bodies: `archer-f`, `archer-m`, `brawler-f`, `brawler-m`, `rogue-f`, `rogue-m`, `friar-f`, `friar-m`, `ranger-f`, `ranger-m`.
- **Rigid** gear uses the generic mounts, adjusted per body type in `byBodyType` where needed. `fits` records that the fit check passed for that body type. `fittedModelUrl` stays null because the item's own model is used.
- **Skinned** gear has no `mounts`. `fits[bodyType].fittedModelUrl` is the GLB fitted to that body type's base mesh and skinned to the skeleton. One item entity covers all body types, so there's no need for a separate entity per body type.
- Sizes follow action-RPG convention: rings and amulets 1×1, daggers 1×2, swords and bows 1×3 or 2×3, helms and gloves 2×2, body armour 2×3, shields 2×2 to 2×3.

## 4. Inventory, loadout, and try-on (people)

Each character gets a grid inventory and a paper doll, like an action RPG. Items sit in a grid, and anything with a slot can be dragged onto the character to wear it. A player can try on anything to see how it looks before keeping it.

This changes what `equipment` is. It isn't canon that the owner approves. It's game state that changes all the time, so it lives in its own store (`characterInventories/{entityId}`), not in entity metadata. Canon (the entity) stays the same, and the manifest doesn't change when someone swaps a hat.

```jsonc
// GET /v1/universes/{id}/entities/{entityId}/inventory
{
  "entityId": "ent_…",
  "bodyType": "archer-f", // from the character's traits; picks the fits below
  "grid": { "cols": 10, "rows": 4 },
  "version": "…", // send it back on writes; a stale version is 409
  "items": [
    { "instanceId": "inv_…", "itemEntityId": "ent_…", "at": { "x": 0, "y": 0 } }, // in the grid
    { "instanceId": "inv_…", "itemEntityId": "ent_…", "at": { "slot": "head" } }, // worn
    {
      "instanceId": "inv_…",
      "itemEntityId": "ent_…",
      "at": { "slot": "main_hand", "state": "held" },
    },
  ],
}
```

- An item instance is either in the grid or worn, never both. Two copies of the same item are two instances.
- An item's grid footprint is `gear.size` (see §3). The server rejects overlaps and anything that goes off the grid.
- There's one item per slot. Wearing something in an occupied slot sends the old item back to the grid, or the call fails if there's no room.
- Item instances have no rolled stats or durability yet. `instanceId` leaves room to add them later without changing the shape.

Writes:

| Call                                           | Does                                                    |
| ---------------------------------------------- | ------------------------------------------------------- |
| `POST …/inventory/items` `{itemEntityId, at?}` | Give the character an item (first free cell if no `at`) |
| `PATCH …/inventory/items/{instanceId}` `{at}`  | Move it in the grid, wear it, or take it off            |
| `DELETE …/inventory/items/{instanceId}`        | Remove it                                               |

Writes need a new `universes.inventory` scope, and either ownership of the universe or a game-server key the owner issues. When the characters are minted, the token holder would get this right too.

**Trying on is client-side and free.** A viewer can put any item from the universe on the paper doll without writing anything, including items the character doesn't have. It only calls the API to keep a change. That works because of the fit rule below.

### What try-on needs from the 3D

Try-on means any item has to show up on any body instantly in the browser, with no Blender pass. So fits are made **per body type, not per character**:

- **Rigid gear** (weapons, quivers, shields): `gear.mounts` holds one mount per body type (`mounts.byBodyType["brawler-m"].stowed`, …). A mount that's missing for a body type falls back to the generic one.
- **Skinned gear** (clothing, armour) has to be modelled on a shared base mesh for each body type, so one fitted GLB fits every character of that body type. This is step 2 of the bible's production pipeline (§6): 10 cleaned-up canonical base meshes. Today every Tripo body is its own mesh, so skinned try-on would need a fit for every character × item pair (101 characters × every wearable). That's the main thing that has to happen before try-on works for clothes and armour. Rigid gear can work now.

Fits are stored on the item, keyed by body type:

```jsonc
"gear": {
  "…": "…",
  "fits": {
    "archer-f": { "status": "pass", "fittedModelUrl": "https://…", "checkedAt": "…", "reportUrl": "https://…" }
  }
}
```

`metadata.puppet.dressedModelUrl` (optional) stays available: a single baked GLB of a character's current look, for places like the wiki that just want one file.

## 5. Backlog

```
GET /v1/universes/{id}/factory-backlog?missing=rig,fit&kinds=person,thing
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
      "fit": [], // for "fit": the body types this item still needs, e.g. ["brawler-m", "rogue-f"]
      "factory": null, // metadata.factory, if a factory already reported on it
    },
  ],
}
```

What each `missing` value means. It's decided on the server from stored fields, never guessed from an empty list:

| `missing`   | Applies to              | Meaning                                                                                                        |
| ----------- | ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| `reference` | person, creature        | No portrait and no `character` reference sheet. Generation should start here.                                  |
| `model`     | person, creature, thing | No model at all.                                                                                               |
| `rig`       | person, creature        | Has a model, but no `riggedModelUrl`.                                                                          |
| `skeleton`  | person, creature        | Rigged, but no declared `skeleton`, so it can't be fit-checked.                                                |
| `gear`      | thing in a slot         | Has a model, but no `gear` block (no slot, fit or mount yet).                                                  |
| `fit`       | thing in a slot         | Has a `gear` block, but at least one body type in `bodyTypes` (`any` = all 10) has no passing entry in `fits`. |

We left out `texture`. Nothing stored today says a model is untextured, so we would have to guess. We'll add it if the factory needs it and we can detect it reliably.

The backlog is computed from the same snapshot as the manifest and returned whole, with no paging, like the manifest. On Greenwood today it would list the 6 lore leads (`reference`, `model`, `rig`), the 101 outlaws (`skeleton` only, until the skeleton id is backfilled), and the item entities that have no `gear` block. Characters never get a `fit` job, so bare outlaws stay off the list.

## 6. Writing results back

This uses the existing submissions flow. Nothing reaches canon until the owner approves it. Two new kinds:

| `kind` | Body                                                                                                                      | On approval                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `rig`  | `entityId`, `url` (rigged GLB), `skeleton`                                                                                | Sets `puppet.riggedModelUrl` and `puppet.skeleton`                                     |
| `fit`  | `entityId` (the item), `bodyType`, `url` (fitted GLB; skinned only), `mount` (rigid only), `report` `{status, reportUrl}` | Sets `gear.fits[bodyType]`, and `gear.mounts.byBodyType[bodyType]` if a mount was sent |

`model` submissions keep working as they do now. Poll `GET …/submissions/{id}`, or subscribe to `submission.reviewed`.

## 7. Factory status on the entity

Written by LOAR when a submission from a factory is approved, and shown in the manifest as `factory`:

```jsonc
"factory": { "stage": "fit", "status": "approved", "submissionId": "…", "reportUrl": "https://…", "updatedAt": "…" }
```

`sandboxId` from the handoff is left out: LOAR has no meaning for it. A factory can put its own ids in `reportUrl` or in the submission `notes`.

## 8. Webhook

The new event `factory.job.ready` can be subscribed to by anyone with asset access. It's sent when an entity gains a `missing` value it didn't have before: a new entity, a new item with a `gear` block, or a body type added to an item.

```jsonc
"data": { "universeId": "0xe919…", "entityId": "ent_…", "missing": ["fit"], "version": "…" }
```

It uses the same signing, retries and auto-disable rules as the other webhooks.

## Open questions

1. **`ranged` slot.** Adopt it and add it to the bible? The other option is folding bows into `off_hand`. Bows and shields can't share a slot if a character carries both.
2. **Base meshes now?** Trying on clothes and armour needs the 10 canonical base meshes (bible §6, step 2). Should that move up from "before the mint" to now? Until it does, only rigid gear can be tried on.
3. **Who writes inventories.** This draft says the universe owner and game-server keys the owner issues, and token holders after the mint. Should anyone else be able to?
4. **Publish the rest of the catalog.** 10 of the 100 catalog items are live as things. The other 90 (and the `gear` blocks for all of them) need publishing before there's much to try on.
5. **Grid size.** 10×4 like most action RPGs, or bigger? Should it be the same for every character, or tied to stats (e.g. STR)?

## Build order once agreed

1. `gear` (with `size`, `mounts`, `fits`), `factory`, and `model.skeleton` in the manifest. Backfill `skeleton: "tripo-biped-41"` on the 101 rigged outlaws, and `gear` from the catalog onto Greenwood things. Add `GET /v1/skeletons/{id}`.
2. The inventory store and API (§4), with the grid and slot checks on the server.
3. A paper-doll viewer in the app: grid, slots, drag to wear, try-on without saving. Rigid gear works on today's bodies.
4. `GET …/factory-backlog`, the `rig` and `fit` submission kinds, and the `factory` status block.
5. The `factory.job.ready` webhook.
6. Skinned gear try-on, once the base meshes exist.
