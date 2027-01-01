# Universe API

For game developers and artists who want to build on a LOAR universe: pull its canon and assets into a game engine or art tool, and send your own work back for the universe owner to review.

- **Read:** one JSON manifest holds the universe's characters, places, items, factions, lore, relations, house style, and every asset you are allowed to have: 3D models (GLB), rigged bodies, animation clips, reference sheets, voice samples, and audio.
- **Use:** every way in comes with usage terms that say what you may do with the IP: commercial use, changes, royalty, credit. You accept them once, and LOAR keeps the record.
- **Submit:** images, 3D models, audio, or a proposed new character, place, or item. A submission waits in the owner's review queue. Nothing reaches canon until the owner approves it, and approved work credits you on the entity.

Production origin: `https://api.loar.fun`.

Machine-readable description: [`GET /v1/openapi.json`](https://api.loar.fun/v1/openapi.json) (OpenAPI 3.1, no key needed). Import it into Postman or Insomnia, or generate a client in any language. Typed clients: [TypeScript](../packages/universe-sdk/README.md) (`@loar/universe-sdk`), [Python](../packages/universe-sdk-python/README.md) (`loar-universe`, no dependencies, runs in Blender), and [C#](../packages/universe-sdk-csharp/README.md) (`Loar.Universe`, for Unity editor tools and .NET servers).

## Getting a key

Sign in at [loar.fun/settings/agent-keys](https://loar.fun/settings/agent-keys) with the account you want to act as, and create a key with these scopes:

| Scope               | Lets the key                                                                      |
| ------------------- | --------------------------------------------------------------------------------- |
| `universes.read`    | Read the access summary, the manifest, and single entities.                       |
| `universes.submit`  | Request access, submit work, list and withdraw your own submissions.              |
| `universes.manage`  | Owner only: review submissions, grant and revoke access, change the API settings. |
| `universes.license` | Take one of the owner's license offers.                                           |

A tool that only sends work back (a fit checker, an exporter) needs one scope: `universes.submit`. Untick everything else when you create it, and add `universes.read` only if the tool also reads the manifest. The scope is not enough on its own: the key's account must also be allowed to submit to that universe, as a team member, through a grant with `submit`, or because the owner opened submissions. Otherwise `POST …/submissions` answers `403` with reason `NO_SUBMIT_ACCESS`; ask with `POST …/access-requests` and `{ "wantSubmit": true }`.

Send the key on every request as `Authorization: Bearer loar_…` or `X-API-Key: loar_…`. Keys are stored hashed and shown once, so keep yours out of your game build and your repo. Call the API from your build tools or a backend. Browsers on other sites are blocked by CORS.

## Sandbox

Try everything before you touch a real universe. The universe id `sandbox` is a built-in demo, Lanternfall, that works with any key:

- You start with a grant that can read and submit. Accept its terms, and the manifest carries real, openly licensed glTF models from the [Khronos sample assets](https://github.com/KhronosGroup/glTF-Sample-Assets): a rigged fox with Survey, Walk, and Run clips (CC BY 4.0), a rigged walking character (CC BY 4.0), and a lantern prop (CC0). Credit lines are in each entity's `fields.assetLicense`.
- Submissions are reviewed instantly: approved, or rejected when the title contains `reject`. Canon never changes, and a withdraw always returns `409`.
- Uploads (up to 25MB) are checked and hashed, not stored. The URL you get back points at `sandbox.invalid` and is only good for sandbox submissions.
- Two free license offers to test with: a 30-day evaluation license, and a commercial one whose terms carry a 5% royalty. Nothing is charged or owed.
- Access requests are approved at once.
- Webhooks are delivered for real. In the sandbox you can subscribe to every event, including the owner events, but you only receive events about your own account.
- Owner actions return `403`: nobody owns the sandbox.
- Your sandbox records are visible only to you. They may be deleted after 7 days.

```bash
curl -s "$LOAR/v1/universes/sandbox" -H "Authorization: Bearer $KEY"
```

## Who can see what

Your access depends on your account's relationship to the universe. The first match wins:

| Level     | How you get it                                                     | Canon + portraits | Assets      | Submit                     |
| --------- | ------------------------------------------------------------------ | ----------------- | ----------- | -------------------------- |
| `owner`   | You created the universe                                           | yes               | yes         | yes, and you review        |
| `team`    | The owner added you to the universe team                           | yes               | yes         | yes                        |
| `grant`   | The owner granted your account access (optionally with an expiry)  | yes               | yes         | if the grant includes it   |
| `license` | You took one of the owner's license offers and it is still running | yes               | yes         | if open submissions are on |
| `public`  | The universe is public and the owner left public read on           | yes               | if opted in | if open submissions are on |

"Assets" means 3D models, rigs, animation clips, reference sheets, style reference images, and audio. Portraits are already public on the wiki, so public readers get those.

A private universe is invite-only. Callers with no access get `404`, so the API cannot be used to check whether a private universe exists. A universe taken down by moderation is closed to everyone except its owner.

### Getting more access

`GET /v1/universes/:id` tells you your level and what you can do. If you need more:

- **Ask the owner.** `POST /v1/universes/:id/access-requests` creates a pending grant. The owner approves it, and your next call has `grant` access. This works for public universes. For a private one, the owner has to invite your account.
- **License it.** `GET /v1/universes/:id/offers` lists the owner's offers. Taking one gives you `license` access until it ends. See [License offers](#license-offers). A license for a single clip or image bought elsewhere on LOAR does not license the universe.

## Usage terms

Being able to download something is not permission to ship it. Every non-owner path into a universe carries usage terms, and the API holds back assets until you have accepted them.

| Access    | Terms                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| `owner`   | None. You hold the rights.                                                                                   |
| `team`    | None from the API. Your agreement with the universe team covers it.                                          |
| `grant`   | Whatever the owner set on your grant. Default: non-commercial, changes allowed, no royalty, credit required. |
| `license` | The terms on the offer you bought, frozen at purchase. Later edits to the offer do not change them.          |
| `public`  | Reference only, unless the owner sets public terms. You may look; you may not ship it.                       |

The terms have these fields:

| Field             | Meaning                                                                        |
| ----------------- | ------------------------------------------------------------------------------ |
| `commercial`      | May be used in a work that is sold or monetized                                |
| `derivatives`     | May be modified: remeshed, restyled, re-rigged, adapted                        |
| `royaltyBps`      | Owed to the universe on revenue from the work, in basis points (100 = 1%)      |
| `attribution`     | `required` or `none`                                                           |
| `attributionText` | The credit line to use, if the owner gave one                                  |
| `covers`          | Which parts the terms cover: `lore`, `images`, `models`, `animations`, `audio` |
| `notes`           | Anything else the owner wants to say                                           |

`GET /v1/universes/:id` and every manifest include a `license` block:

```jsonc
"license": {
  "basis": "grant",
  "termsId": "trm_8c1f0a9b2d3e4f5a6b7c",
  "terms": { "commercial": false, "derivatives": true, "royaltyBps": 0, "attribution": "required",
             "attributionText": null, "covers": ["lore","images","models","animations","audio"], "notes": null },
  "summary": "Non-commercial use only; changes and adaptations allowed; no royalty; credit required. Covers: lore, images, models, animations, audio.",
  "acceptRequired": true,
  "accepted": false,
  "acceptedAt": null,
  "assetsWithheld": true
}
```

While `assetsWithheld` is true, the manifest has the canon and portraits but `assets` is `null`. Accept with:

```
POST /v1/universes/:id/terms/accept   {"termsId": "trm_8c1f0a9b2d3e4f5a6b7c"}
```

Pull the manifest again and the assets are there. The `termsId` is a hash of the terms. If the owner changes them, you get a new id, the assets are held back again, and accepting the old id returns `409`. Each acceptance is stored with a full copy of the terms you agreed to, your account ID, the key you used, and the time. That record is what you and the owner both point to later.

If you build with an AI agent, have it show you the summary and accept only what you agreed to. Accepting is binding on your account.

## REST endpoints

| Method   | Path                                                                          | Scope               |
| -------- | ----------------------------------------------------------------------------- | ------------------- |
| `GET`    | `/v1/universes/:id`                                                           | `universes.read`    |
| `GET`    | `/v1/universes/:id/manifest`                                                  | `universes.read`    |
| `GET`    | `/v1/universes/:id/production`                                                | `universes.read`    |
| `GET`    | `/v1/universes/:id/entities/:entityId`                                        | `universes.read`    |
| `GET`    | `/v1/universes/:id/story-points`                                              | `universes.read`    |
| `GET`    | `/v1/universes/:id/npcs`                                                      | `universes.read`    |
| `GET`    | `/v1/universes/:id/characters/:characterId/npc`                               | `universes.read`    |
| `POST`   | `/v1/universes/:id/characters/:characterId/dialogue`                          | `universes.read`    |
| `POST`   | `/v1/universes/:id/characters/:characterId/quests`                            | `universes.read`    |
| `POST`   | `/v1/universes/:id/characters/:characterId/barks`                             | `universes.read`    |
| `POST`   | `/v1/universes/:id/scenes`                                                    | `universes.read`    |
| `POST`   | `/v1/universes/:id/hear`                                                      | `universes.read`    |
| `GET`    | `/v1/universes/:id/characters/:characterId/players/:playerId`                 | `universes.read`    |
| `PATCH`  | `/v1/universes/:id/characters/:characterId/players/:playerId`                 | `universes.read`    |
| `DELETE` | `/v1/universes/:id/characters/:characterId/players/:playerId`                 | `universes.read`    |
| `POST`   | `/v1/universes/:id/characters/:characterId/players/:playerId/quests`          | `universes.read`    |
| `PATCH`  | `/v1/universes/:id/characters/:characterId/players/:playerId/quests/:questId` | `universes.read`    |
| `POST`   | `/v1/universes/:id/terms/accept`                                              | `universes.read`    |
| `GET`    | `/v1/universes/:id/offers`                                                    | `universes.read`    |
| `POST`   | `/v1/universes/:id/licenses`                                                  | `universes.license` |
| `GET`    | `/v1/universes/:id/licenses`                                                  | `universes.read`    |
| `POST`   | `/v1/universes/:id/royalties`                                                 | `universes.license` |
| `GET`    | `/v1/universes/:id/royalties`                                                 | `universes.read`    |
| `POST`   | `/v1/universes/:id/access-requests`                                           | `universes.submit`  |
| `GET`    | `/v1/universes/:id/submissions`                                               | `universes.submit`  |
| `POST`   | `/v1/universes/:id/submissions`                                               | `universes.submit`  |
| `GET`    | `/v1/universes/:id/submissions/:subId`                                        | `universes.submit`  |
| `DELETE` | `/v1/universes/:id/submissions/:subId`                                        | `universes.submit`  |
| `POST`   | `/v1/universes/:id/uploads?filename=`                                         | `universes.submit`  |
| `GET`    | `/v1/universes/:id/webhooks`                                                  | `universes.read`    |
| `POST`   | `/v1/universes/:id/webhooks`                                                  | `universes.read`    |
| `PATCH`  | `/v1/universes/:id/webhooks/:hookId`                                          | `universes.read`    |
| `DELETE` | `/v1/universes/:id/webhooks/:hookId`                                          | `universes.read`    |
| `POST`   | `/v1/universes/:id/webhooks/:hookId/test`                                     | `universes.read`    |

Errors come back as `{"error":{"code":"FORBIDDEN","reason":"MISSING_SCOPE","message":"..."}}` with the matching HTTP status. `code` is always there. `reason` is there when one specific rule failed; branch on it, not on `message`:

| `reason`                 | Status | Means                                                                                                   |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------------------- |
| `MISSING_SCOPE`          | 403    | The key lacks the scope this call needs.                                                                |
| `NO_SUBMIT_ACCESS`       | 403    | The key's account may read this universe but not submit to it.                                          |
| `ENTITY_NOT_FOUND`       | 404    | `entityId` is not in this universe.                                                                     |
| `URL_NOT_FETCHABLE`      | 400    | LOAR could not fetch `url`: an error status, a redirect, a timeout, or a private address.               |
| `FILE_TOO_LARGE`         | 413    | Over 100MB (12MB for `dataBase64`).                                                                     |
| `UNSUPPORTED_FORMAT`     | 415    | The file type is not allowed, or `url` serves a web page rather than the file.                          |
| `TOO_MANY_PENDING`       | 429    | You already have 25 submissions waiting in this universe.                                               |
| `IDEMPOTENCY_KEY_REUSED` | 409    | This `Idempotency-Key` was used for a different body.                                                   |
| `METADATA_TOO_LARGE`     | 413    | `metadata` is over 16KB.                                                                                |
| `NPC_UNAVAILABLE`        | 412    | NPCs are not turned on for this server, or not open to your account yet.                                |
| `NPC_NOT_OFFERED`        | 403    | The universe's team has not turned this character on for games.                                         |
| `NO_ASSET_ACCESS`        | 403    | Your account may read this universe but not use its characters. Ask the owner, or take a license offer. |
| `QUEST_NOT_FOUND`        | 404    | This player has not taken that quest from this character.                                               |
| `TOO_MANY_QUESTS`        | 409    | This player already has 10 unfinished quests from this character.                                       |
| `TERMS_NOT_ACCEPTED`     | 403    | Accept the current usage terms first.                                                                   |

Each address gets 120 requests a minute, and 20 of those may be writes (POST, PATCH, or DELETE). Calls about characters (`/characters/…`, `/npcs`, `/scenes`, `/hear`) don't count towards that: your server may send 1,200 of them a minute, because it speaks for all of your players.

Every endpoint is also a tRPC procedure under `universeApi.*` (`access`, `manifest`, `production`, `entity`, `storyPoints`, `npcs`, `npcStatus`, `npcDialogue`, `npcQuests`, `npcBarks`, `npcScene`, `npcHear`, `npcPlayer`, `npcRemember`, `npcForget`, `npcStartQuest`, `npcReportQuest`, `acceptTerms`, `requestAccess`, `submit`, `listSubmissions`, `getSubmission`, `withdrawSubmission`, `listOffers`, `buyLicense`, `listLicenses`, `reportRoyalty`, `listRoyaltyReports`, `listWebhooks`, `createWebhook`, `updateWebhook`, `deleteWebhook`, `testWebhook`). Uploads are REST only. The owner actions are tRPC only; see [Owner actions](#owner-actions). For the tRPC call shape, see [pipeline-integration.md](pipeline-integration.md#http-shape).

## The manifest

```
GET /v1/universes/:id/manifest?kinds=person,place,thing&assets=1
```

- `kinds`: optional comma-separated filter. Relations that point outside the filter are dropped.
- `assets=0`: skip assets even if you are allowed them. The response is smaller.

The response carries an `ETag`. Send it back as `If-None-Match` and you get `304 Not Modified` until the canon changes. `version` in the body is the same hash, so you can also key a local cache on it.

```jsonc
{
  "schemaVersion": 1,
  "version": "3f9c1a0d5be27e41",
  "generatedAt": "2026-12-12T10:00:00.000Z",
  "universe": {
    "id": "0xabc…",
    "name": "Brassport",
    "description": "…",
    "imageUrl": "…",
    "creator": "0x…",
    "chain": "evm",
    "isPrivate": false,
  },
  "access": {
    "level": "grant",
    "canRead": true,
    "canReadAssets": true,
    "canSubmit": true,
    "canManage": false,
    "expiresAt": null,
  },
  "license": {
    "basis": "grant",
    "termsId": "trm_…",
    "accepted": true,
    "assetsWithheld": false,
    "…": "see Usage terms",
  },
  "style": {
    "styleGuide": "Painterly, warm brass and teal…",
    "loreRules": [{ "rule": "No firearms", "type": "DONT" }],
    "negativePrompts": ["photoreal"],
    "referenceImageUrls": ["https://…"],
    "canonStylePackEntityId": "…",
  },
  "entities": [
    {
      "id": "ent_…",
      "name": "Ari",
      "kind": "person",
      "description": "A courier who never takes the same route twice.",
      "parentId": null,
      "portraitUrl": "https://…/ari.png",
      "appearance": "Wiry, short copper hair, a patched teal coat…",
      "fields": { "personality": "Stubborn", "age": 23, "tags": ["courier"] },
      "assets": {
        "references": { "character": ["https://…"], "outfit": ["https://…"] },
        "locks": { "face": true },
        "visualReferenceUrls": ["https://…"],
        "model": {
          "glbUrl": "https://…/ari-rigged.glb",
          "webGlbUrl": "https://…/ari-rigged-web.glb",
          "rigged": true,
          "rigType": "biped",
          "riggedGlbUrl": "https://…/ari-rigged.glb",
          "staticGlbUrl": "https://…/ari.glb",
          "thumbnailUrl": "https://…",
          "turntableUrl": null,
          "usdzUrl": null,
          "provider": "tripo",
          "animations": [
            {
              "name": "walk",
              "preset": "preset:walk",
              "url": "https://…/ari-walk.glb",
              "webUrl": null,
            },
          ],
          "alternates": [],
        },
        "voiceSampleUrl": "https://…/ari.mp3",
        "audio": [{ "url": "https://…", "role": "sfx", "title": "Coat rustle" }],
      },
      "contributors": [{ "uid": "0x…", "credit": "Mina K." }],
      "updatedAt": "2026-12-10T18:22:00.000Z",
    },
  ],
  "relations": [{ "sourceId": "ent_ari", "targetId": "ent_brassport", "type": "located_in" }],
  "truncated": false,
}
```

Notes:

- `assets` is `null` when your access does not include assets.
- `model.glbUrl` is the best body to load: the rigged one if there is one, otherwise the static model. `webGlbUrl` is a compressed copy for WebGL and mobile. Use `glbUrl` for anything you will edit.
- Each animation is its own GLB retargeted onto the rig, one clip per file.
- `fields` holds the entity's lore and profile text. URLs never appear there.
- Entity kinds: `person`, `place`, `thing`, `faction`, `event`, `lore`, `species`, `vehicle`, `technology`, `organization`, `moodboard`, `style_pack`, plus the structural kinds `timeline`, `reality`, `dimension`, `plane`, `realm`, `domain`. Real-person likeness entities are never included.
- Relation types: `allied_with`, `enemy_of`, `member_of`, `located_in`, `created_by`, `owns`, `related_to`, `appears_in`, `rules`, `uses`.
- The manifest holds at most 1,000 entities. `truncated: true` means there were more. Use `kinds` to split the pull.

## Production status

Every entity in the manifest (and from `GET …/entities/:entityId`) has a `production` block that says where it stands in the asset pipeline. It's built for asset factories and outsourcers: what's done, what's missing, what's blocked, what's waiting for the owner, and what to make next. It's computed from what is stored on every read, never guessed from an empty list.

```jsonc
"production": {
  "pipeline": "character",
  "stages": {
    "reference": { "status": "missing", "required": true, "detail": "no portrait or reference sheet", "blockedBy": null },
    "model":     { "status": "in_review", "required": true, "detail": "a submission is waiting for the owner", "blockedBy": null },
    "rig":       { "status": "blocked", "required": true, "detail": "needs model first", "blockedBy": "model" }
  },
  "missing": ["reference", "model", "rig"],
  "next": "reference",
  "complete": false,
  "skeleton": null,
  "skeletonSource": null,
  "gear": null,
  "factory": null
}
```

| Pipeline    | Kinds              | Stages                                                            |
| ----------- | ------------------ | ----------------------------------------------------------------- |
| `character` | `person`           | `reference`, `model`, `rig`                                       |
| `item`      | `thing`, `vehicle` | `model`, plus `gear` when the item has an equipment slot          |
| `place`     | `place`            | `reference`, and `model` (optional: doesn't hold back `complete`) |
| `none`      | everything else    | none                                                              |

| Status        | Meaning                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------ |
| `done`        | It exists. `detail` says what, e.g. `reference sheet` or `biped, skeleton tripo-biped-41`. |
| `missing`     | Nothing yet, and nothing stops you making it.                                              |
| `blocked`     | An earlier stage comes first (`blockedBy`). A rig needs a model.                           |
| `in_review`   | A submission for it is waiting for the owner. Owners see everyone's; you see your own.     |
| `needs_check` | It exists but can't be verified, e.g. a rig whose skeleton is unknown.                     |

- `next` is the first stage that's `missing` or `needs_check`. It's null when everything left is done, blocked or in review.
- `skeleton` names the rig's bone standard. `declared` means the owner stored it. `inferred` means LOAR worked it out: a Tripo biped rig is `tripo-biped-41` (41 joints, no fingers).
- `gear` is `{ slot, fit, size, source }` for equippable items. Slots: `head`, `torso`, `arms`, `hands`, `legs`, `feet`, `back`, `quiver`, `main_hand`, `off_hand`, `ranged`. `source: "catalog"` means only the slot is known yet, so the `gear` stage is missing until fit (`rigid` or `skinned`) and inventory size are set.
- `factory` is what a factory last reported, once one of its submissions was approved: `{ stage, status, submissionId, reportUrl, updatedAt }`.
- A character's empty equipment list is never work: characters can start with no gear.

### Gear

Equippable items carry their full spec in `assets.gear` (and only for callers with asset access):

```jsonc
"gear": {
  "slot": "main_hand",
  "fit": "rigid",                         // rigid: parented to one bone; skinned: weighted to the skeleton
  "size": [1, 2],                         // inventory grid cells [w, h], in a 10x4 grid
  "iconUrl": "https://…",
  "bodyTypes": ["any"],                   // or e.g. ["brawler-m", "brawler-f"]
  "skeleton": "tripo-biped-41",
  "mounts": {                             // rigid only
    "stowed": { "bone": "Pelvis", "position": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": 1, "calibrated": false },
    "held":   { "bone": "R_Hand", "position": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": 1, "calibrated": false },
    "byBodyType": {}                      // per-body-type overrides, same shape
  },
  "grip": null,                           // rigid only: model-space point that sits in the hand
  "fits": { "archer-f": { "status": "pass", "fittedModelUrl": "https://…", "checkedAt": "…", "reportUrl": "https://…" } }
}
```

- Positions are metres in the bone's local space, and rotations are quaternions `[x, y, z, w]`.
- `calibrated: false` means the mount names the right bone, but its offsets are a slot default that nobody has checked on a body yet.
- Body types are `archer`, `brawler`, `rogue`, `friar` and `ranger`, each `-f` or `-m`.
- The `gear` production stage is `missing` until slot, fit and size are stored.
  - Rigid gear: the stage is `needs_check` until every mount is calibrated.
  - Skinned gear: the stage is `needs_check` until at least one body type has a passing fit.
- `production.gear` adds `mountsCalibrated`, `fitsPassed` and `fitsNeeded`, so a factory can tell how much fitting is left.

To see the whole universe at once without canon text or asset URLs:

```
GET /v1/universes/:id/production?kinds=person,thing&missing=rig,gear&incomplete=1
```

It returns `{ universeId, version, generatedAt, summary, entities[], truncated }`. Each entry in `entities` is `{ id, name, kind, updatedAt, production }`. `summary` counts every entity, whatever the filters: `entities`, `complete`, `stages` (per stage, how many are in each status), and `next` (how many entities each stage is the next job for). `version` is the manifest version it came from.

## NPC dialogue and quests

Characters (`kind: "person"`) can talk to players and hand out quests that fit the universe's canon. Both are written by AI, and both work in the sandbox with fixed replies.

NPCs are a prototype, open only to accounts LOAR has let in. For everyone else, every NPC call, the sandbox included, answers 412 with the reason `NPC_UNAVAILABLE`.

A talking character is the owner's IP, so the same rule applies as for models and audio: you need [asset access](#who-can-see-what), and you must have accepted the [usage terms](#usage-terms). The universe's team also chooses which characters games may use: `GET /v1/universes/:id/npcs` lists them as `{ id, name }`. `GET …/characters/:characterId/npc` tells you whether a character is ready for you: `{ character, ready, blockers[], voice, greeting, storyPoints[] }`.

```
GET  /v1/universes/:id/story-points
POST /v1/universes/:id/characters/:characterId/dialogue
     {"message": "Who hurt you?", "storyPoint": "ep_2", "situation": "The player just returned her lute.",
      "history": [{"who": "visitor", "text": "Hello."}, {"who": "character", "text": "You again."}]}
POST /v1/universes/:id/characters/:characterId/quests
     {"count": 3, "storyPoint": "ep_2"}
```

- **`storyPoint`** places the character in time: `start`, or the id of the episode that has just happened. They know nothing later, and nothing nobody told them. The default is the latest episode. Because wiki entries carry no dates, AI sorts what each character knows, so read a few conversations before you rely on it to guard a twist.
- **`situation`** is what has happened in your game. The character treats it as true, so set it from your game's state, not from player input.
- **Speaking first.** Leave out `message` when a player walks up, and the character greets them: with the team's own greeting if there is one, otherwise with a line written on the spot.
- **Actions.** Send `actions`, what the character can do in your game right now, and they may choose one: `[{"name": "give_item", "description": "Hand over something they carry", "args": [{"name": "item", "options": ["lute", "key"]}]}]`. The answer's `action` is `{ name, args: [{ name, value }] }` or `null`. It is always one you offered, with every argument filled in and any `options` respected. A player can still talk a character into things, so let your server decide whether it happens.
- **Memory and trust.** Send `playerId` and the character remembers that player from one session to the next, and trusts them more or less (`trust`, 0 to 100, starting at 50). One exchange moves it by at most 10. Use an id of your own, never a name or an email address, and a separate one for each save game: a player who goes back in the story would otherwise meet a character who remembers later events. Players belong to your account; other developers can't see them. `PATCH …/characters/:characterId/players/:playerId` with `{ facts, trustChange }` tells a character what the player did in your game, `GET` shows what they remember, and `DELETE` erases it.
- **Quests in conversation.** Send `quests` and the character can hand one out. See [Quests players take](#quests-players-take).
- **Suggestions.** Send `"suggestions": 3` for things the player could say next, for a dialogue wheel or a controller.
- **Language.** Send `"language": "French"` (or a code such as `pt-BR`) to have everything spoken in it. This also works for quests, barks and scenes.
- **Dialogue** returns `{ reply, mood, character, storyPoint, action, suggestions, trust, quest, audio, audioError }`. LOAR stores no conversation: send `history` (up to 30 lines) each time. `mood` is `neutral`, `happy`, `sad`, `angry`, `afraid` or `surprised`, for picking an animation.
- **Audio.** Send `"speak": true` to get the reply spoken as well: `audio` is `{ contentType, base64 }`, an MP3. It uses the voice the universe's team picked for the character, or a stock voice you pass as `"voice": {"modelId": "...", "voiceId": "..."}` (ids from the tRPC query `tts.listModels`, from the models marked `forNpcs`: ElevenLabs, Cartesia and Deepgram). It is paid by your account: your own key for that voice provider, or your credits. The API key also needs the `generation.audio` scope. If the voice fails you still get the text, with the cause in `audioError`. The sandbox has no audio.
- **Lip-sync.** Add `"timings": true` to `speak` and `audio.timings` says when each word is spoken: `[{ word, start, end }]`, in seconds from the start of the audio. ElevenLabs and Cartesia voices have it; for Deepgram it is null, so use the loudness instead. With a Cartesia voice the timed audio is WAV, not MP3: check `audio.contentType`.
- **Quests** return `{ giver, storyPoint, quests[], rejected }`. Each quest has spoken lines, objectives and `canonBasis`, the canon passages it grows out of, word for word. An objective's `target` is a real entity from the manifest, or `null` when it has no named target. Quests that contradict canon are dropped and counted in `rejected`, so you may get fewer than you asked for.

### Quests players take

A character can hand out a quest, remember who took it, and know how it is going.

```
POST  /v1/universes/:id/characters/:characterId/dialogue
      {"playerId": "save-1", "message": "I'll find it.", "quests": [{"id": "lute", "title": "The Missing Lute",
       "summary": "Find the lute she lost in the flood.", "objectives": [{"description": "Find the lute"}]}]}
PATCH /v1/universes/:id/characters/:characterId/players/:playerId/quests/:questId
      {"progress": [1]}
```

1. **Offer.** Write quests yourself, or generate them with the `quests` endpoint and review them. Give each one an `id` and send up to 5 as `quests` with the dialogue. A generated quest fits as it is once it has an id. `playerId` is required.
2. **Take.** The character brings a quest up when it fits. When the player agrees, it is saved, and the answer's `quest` holds it. Until then `quest` is `null`. AI decides whether the player agreed, so show the new quest on screen and let them drop it. To hand one out from your own UI instead, `POST …/players/:playerId/quests` with `{ quest }`.
3. **Report.** Send `progress`: how many of each objective are done in all, in order. Once all are done the quest is `done`, and you get its `completeLine` to show. Send `{"failed": true}` if the player fails or gives up. `justEnded` is true only on the call that ended the quest. Finishing one raises trust by 10, failing one lowers it by 10.

The character is told what your game reported, and that a player who claims more is wrong or lying. So always report from your server, never from the game client. Only the character who gave a quest knows about it.

A quest id is given to a player once, also after it is done: use a new id for a quest that can be repeated. A player can have 10 unfinished quests from one character. The oldest ended ones are dropped after 40, and can then be offered again. `GET …/players/:playerId` lists them, and `DELETE` erases them with the rest.

### Lines written ahead of play

```
POST /v1/universes/:id/characters/:characterId/barks   {"count": 10, "situation": "It is raining."}
POST /v1/universes/:id/scenes                          {"characterIds": ["ent_a", "ent_b"], "topic": "The missing lute", "count": 6}
```

- **Barks** are up to 20 short lines a character mutters or calls out as players pass: `lines: [{ text, mood }]`.
- **Scenes** are two to four characters talking to each other, up to 10 lines: `lines: [{ character, text, mood }]`. Each line is written from what its speaker knows, so nobody gives away a secret only another character knows.

Generate both once, read them, and ship them with your game. Playing them again needs no AI call, which is how to keep a busy game under the limits.

### What it costs

You pay in credits for what each call uses, in fractions of a credit: what the model and the voice cost LOAR, plus 35%. Your players never pay LOAR. Longer histories, bigger universes and voices cost more; a reply that fails costs nothing, and neither do the sandbox and the team's own greeting without a voice. With your own voice provider key, LOAR doesn't charge for the voice. Listening (`/hear`) is priced by the clip.

Credits leave your balance a few at a time, so your history shows one "npc" row for many lines. LOAR sends you a notification when they run out, at most once a day.

### When your credits run out

Dialogue keeps going, and `source` in the reply says how:

| `source`  | What answers                                                                                                                                                                                                                                                                                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai`      | The normal model. You have credits.                                                                                                                                                                                                                                                                                                                                              |
| `own_gpu` | A small model on your own computer, through [LOAR GPU](own-gpu.md#game-characters). Only for characters from your own universe, because your computer is sent their private background, and only for characters without off-limits topics, because the small model lets secrets slip. It serves about one player at a time and is less clever: test your characters on it first. |
| `written` | A short line that fits anything, such as "The pot needs me." It answers nothing, and picks no action or quest. LOAR has these written, at no charge, after a character's first paid line at a story point and in a language.                                                                                                                                                     |

Your own GPU gets up to 15 seconds to answer; after that the player hears a written line, and the GPU is left alone for 30 seconds. There is a voice only if you have your own voice provider key. If there is no written line yet either, dialogue answers `403` with the reason `INSUFFICIENT_CREDITS`, as `/hear` without a key of your own, barks, scenes and quests always do.

### Limits

The first call for a character at a story point is the slowest, and quests can take minutes. Generate quests ahead of play and review them before you ship. Limits are 300 lines of dialogue, 40 quest calls, and 40 barks and scenes together an hour per account. With `playerId`, each player gets at most 120 lines an hour, so one of them can't use up everyone's. A `503` with `Retry-After` means the model is overloaded for the moment: try again after that many seconds. Edits to the wiki reach characters within 30 seconds. Call from your own server: never put the key in a game.

### Setting up your own characters

To make a new character, open the **NPCs** page and choose **Create NPC**. It adds the character to your universe's wiki and opens its settings.

If you're on the universe's team, open **Talk to characters & branch** in your universe's sidebar, then the **NPC settings** tab. For each character you choose:

- **Whether games can use them.** Off until you turn it on. It applies to everyone who has access to your universe's assets and has accepted your terms.
- **How they speak**, a greeting, and a voice.
- **Background:** their past, opinions, relationships and secrets, up to 4,000 characters. It isn't in the wiki and the API never returns it, but the character knows it and may tell a player parts of it. They know it at every point in the story, so keep later events out. For something they must never say, add an off-limits topic too.
- **Web search.** Off until you turn it on. When a player asks about the real world, the character looks it up and answers in their own words, and that reply takes longer. The search words go to [Nimble](https://www.nimbleway.com), written from the conversation alone: your background and off-limits topics are never part of them. If a search fails, or after 100 searches an hour per account (20 per `playerId`), the character answers from what they know. It works in dialogue, not in barks, scenes or quests. Leave it off for characters who shouldn't know our world.
- **Off-limits topics.** Only your team can see the list, because a topic can be a spoiler itself. The character's AI is not given what your story says about them, and a second AI call reads every reply, bark, scene and quest and replaces or drops what gives something away. This makes replies a little slower, and no check is perfect, so test the character in the chat next to the settings. A topic is only as well kept as it is described: "Her brother Oren and how he died" works better than "family".

These settings apply on LOAR's own chat page as well as in games. Over tRPC they are `showrunner.npcSettings`, `showrunner.setNpc` and `showrunner.setVoice` (changes need the `entities.update` scope).

## Put a character in your game

An API key must never be inside a shipped game. The NPC kit puts a small relay between your game and LOAR. The relay holds the key, answers only for the characters you list, and limits how often each player can talk.

| File                                                              | Goes                                                                                                   |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [loar-npc-relay.mjs](https://loar.fun/npc-kit/loar-npc-relay.mjs) | On your server. Node 18+, no dependencies.                                                             |
| [loar-npc.js](https://loar.fun/npc-kit/loar-npc.js)               | In a web game. Plays the voice and drives the mouth; has a helper for three.js.                        |
| [LoarNpc.cs](https://loar.fun/npc-kit/LoarNpc.cs)                 | On a character in Unity, next to an `AudioSource`.                                                     |
| [LoarNpc-unreal.zip](https://loar.fun/npc-kit/LoarNpc-unreal.zip) | In the `Plugins` folder of an Unreal Engine 5 project.                                                 |
| [loar_npc.gd](https://loar.fun/npc-kit/loar_npc.gd)               | In Godot 4, as a node under the character.                                                             |
| [example.html](https://loar.fun/npc-kit/example.html)             | Next to the relay: a page where you talk to the character. Open it through the relay, not on loar.fun. |

1. Check the character with `GET …/characters/:characterId/npc` and clear any `blockers`.
2. Create an API key with the scopes `universes.read` and `generation.audio`. To pay for the voice, add your own ElevenLabs, Cartesia or Deepgram key in LOAR's settings, or use credits.
3. Put `loar-npc-relay.mjs`, `loar-npc.js` and `example.html` in one folder and run:

   ```bash
   LOAR_API_KEY=loar_… LOAR_UNIVERSE=0x… LOAR_CHARACTERS=ent_ari \
     LOAR_VOICE=aura-2-deepgram:aura-2-luna-en node loar-npc-relay.mjs
   ```

   Open `http://localhost:8787` and talk. `LOAR_VOICE` is only needed when the universe's team hasn't picked a voice. With `LOAR_UNIVERSE=sandbox LOAR_CHARACTERS=ent_sbx_ember` you can try it without access to a universe, using the browser's own voice.

4. Connect it to your character.

   ```js
   // Web, three.js
   import { LoarNpc, mouthOf } from './loar-npc.js';
   const npc = new LoarNpc({ relay: 'https://my-game.example/npc', characterId: 'ent_ari' });
   const mouth = mouthOf(model);
   await npc.greet(); // they speak first; call it from a click or key press
   const { reply, mood } = await npc.say('Who are you?');
   // each frame, after mixer.update(dt):
   mouth(npc.mouth());
   ```

   In Unity, add `LoarNpc` to the character, set `relayUrl` and `characterId`, choose the mouth blend shape or jaw bone, call `Greet()` when the player walks up and `Say(text)` after that, and connect `OnLine` to subtitles and `OnMood` to your Animator. `OnQuest` fires when the player takes a quest. For push-to-talk, call `StartListening()` when a key goes down and `StopListening()` when it comes up.

   In Unreal, unzip the plugin into your project's `Plugins` folder and rebuild (you need Unreal's C++ tools, also for a Blueprint project). Add the **Loar Npc** component to the character, set `RelayUrl`, `CharacterId`, `Attenuation` (without one, the voice is heard everywhere) and `MouthMorphTarget`, call `Greet` and `Say` from Blueprint or C++, and bind `OnLine`, `OnMood`, `OnAction`, `OnQuest` and `OnSuggestions`. To move a jaw bone instead of a morph target, read `GetMouthOpen` in your Animation Blueprint. `SayRecording` takes a WAV of the player's voice, which you can record with Unreal's Audio Capture plugin.

   In Godot, add `loar_npc.gd` as a node under the character, set `relay_url`, `character_id` and `voice_player`, call `greet()` and `say(text)`, and connect the `line`, `mood_changed`, `action`, `quest_started` and `suggested` signals.

   To let players talk through the microphone in a web game: `const words = await npc.listen(); if (words) await npc.say(words);`. It ends when they stop talking, or when you call `npc.doneListening()`. To let them choose a microphone, fill a list from `await npc.microphones()` and pass the `deviceId` to `listen`. Where the browser has its own speech recognition it is used, free (Chrome sends the sound to Google). In Firefox and Brave, or with a chosen microphone, the relay sends the recording to `POST …/hear`, which also needs the `generation.audio` scope and uses your speech provider key or credits. Set `LOAR_LISTEN_WITH` to pick the speech-to-text model: `nova-3-deepgram`, `scribe-v2-elevenlabs` or `ink-whisper-cartesia`. Microphones in Unity and Unreal always go through the relay.

For a real game, import `createRelay` and pass `context`. It checks the player's login and takes the story point from their saved progress. The `player` id it returns also gives the character a memory of that player. Pass `quests` to let them hand out quests, and call `relay.reportQuest({ player, characterId, questId, progress })` from your server as the player gets on. Pass `actions` to let characters act, and do anything valuable, such as adding an item to an inventory, in `onLine`: it runs on your server with the player and the chosen action, and if it fails the game isn't told to carry the action out.

Never let the game client send the story point: a player could jump ahead and hear spoilers.

The limits above are per LOAR account, not per player, so 300 lines an hour is shared by everyone playing.

### With an AI assistant (MCP)

Connect LOAR's MCP server, then ask for "Ari from universe 0x… as a talking NPC in my game":

```bash
claude mcp add --transport http loar https://mcp.loar.fun/mcp
```

`loar_npc_list` shows the characters you can use. `loar_npc_setup` says what is missing and returns the model, story points, files and steps for your engine. `loar_npc_talk`, `loar_npc_quests` and `loar_npc_voices` let the assistant try the character first, `loar_npc_barks` and `loar_npc_scene` write lines to ship with the game, `loar_npc_compare` tries a character on a small model on your own GPU ([own-gpu.md](own-gpu.md#game-characters)), and `loar_npc_configure` and `loar_npc_set_voice` set it up if you run the universe. `loar_universe_manifest` brings the rest of the world: models, rigs, animations and lore.

## Submitting work

```
POST /v1/universes/:id/submissions
```

| Field            | Required                                    | Notes                                                                                                                       |
| ---------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `kind`           | yes                                         | `image`, `model`, `audio`, or `entity`                                                                                      |
| `title`          | yes                                         | Up to 200 characters                                                                                                        |
| `rights`         | yes                                         | `original` (you made it) or `licensed` (you have the rights to it)                                                          |
| `url`            | one of `url` or `dataBase64` (not `entity`) | Public `https` URL the server can fetch                                                                                     |
| `dataBase64`     |                                             | File bytes, up to 12MB decoded. Add `filename` and `mimeType`. Bigger: see [Uploading large files](#uploading-large-files). |
| `entityId`       | one of `entityId` or `proposedEntity`       | The existing character, place, or item this is for                                                                          |
| `proposedEntity` |                                             | `{ name, kind, description }` for something new. `kind` is a creator kind.                                                  |
| `referenceSlot`  | no                                          | Images: `character`, `outfit`, `prop`, `environment`, or `style`                                                            |
| `audioRole`      | no                                          | Audio: `voice`, `sfx`, `music`, or `ambience` (default `sfx`)                                                               |
| `notes`          | no                                          | Anything the owner should know                                                                                              |
| `metadata`       | no                                          | JSON for the reviewer, up to 16KB. `fitCheck` has a fixed shape and is shown on the review card; see below.                 |
| `idempotencyKey` | no                                          | Same as the `Idempotency-Key` header. Send one or the other.                                                                |
| `credit`         | no                                          | How you want to be credited. Defaults to your account ID.                                                                   |

Audio has to target an existing entity. An `entity` submission can carry an image (it becomes the portrait) or a model (it becomes the model), or no file at all.

The response is `201` with the whole submission, including `id` and `status` (`pending` until the owner decides).

A `url` is checked before the submission is stored: LOAR asks for it (`HEAD`, or a one-byte `GET` if the host refuses `HEAD`), and it must answer 2xx without a redirect, be at most 100MB when the host says its size, and not be a web page. LOAR keeps the `url` you sent; it does not copy the file. If your link can expire or be deleted, upload the file with [`POST …/uploads`](#uploading-large-files) and submit the URL that returns instead. The sandbox does not fetch URLs.

Accepted formats: `glb`, `gltf`, `fbx`, `obj`, `usdz`, `vrm` for models (the manifest and LOAR's viewer use GLB, so send GLB if you can); `png`, `jpg`, `jpeg`, `webp`, `gif` for images; `wav`, `mp3`, `ogg`, `flac`, `m4a` for audio.

### Retrying safely

Send an `Idempotency-Key` header (up to 200 printable ASCII characters) to make a submission safe to retry. The same key from the same account in the same universe returns the first submission, with `200` instead of `201` and an `Idempotent-Replayed: true` header, and creates nothing. The body must match the first request; a different body with the same key is `409 IDEMPOTENCY_KEY_REUSED`. A good key is the file's content hash: one fitted model, one submission, ever. Keys do not expire, so a replay also returns a submission that was since approved or rejected, with its current status.

### Metadata and fit checks

`metadata` is free JSON for the reviewer. LOAR stores it, returns it on the submission, and never applies it to canon. One key has a fixed shape and is shown on the owner's review card:

```jsonc
"metadata": {
  "fitCheck": {
    "pass": true,                 // required
    "overlapPairs": 0,
    "tries": 2,
    "gear": "bow",
    "gearBone": "mixamorig:LeftHand",
    "renders": ["https://…/front.png", "https://…/side.png"],  // https, up to 12, shown as thumbnails
    "reportUrl": "https://…/report.json",
    "tool": "3D Factoryline"
  }
}
```

A full fit-check submission, safe to retry:

```bash
HASH=$(sha256sum equipped.glb | cut -d' ' -f1)
URL=$(curl -s -X POST "$LOAR/v1/universes/$UNIVERSE/uploads?filename=$ENTITY-$HASH.glb" \
  -H "Authorization: Bearer $KEY" --data-binary @equipped.glb | jq -r .url)
curl -s -X POST "$LOAR/v1/universes/$UNIVERSE/submissions" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: sha256:$HASH" \
  -d "{\"kind\":\"model\",\"entityId\":\"$ENTITY\",\"url\":\"$URL\",\"title\":\"Fit-check GLB\",\"rights\":\"original\",
       \"metadata\":{\"fitCheck\":{\"pass\":true,\"overlapPairs\":0,\"tries\":2,\"gearBone\":\"mixamorig:LeftHand\"}}}"
```

Then poll `GET …/submissions/:id`, or subscribe to `submission.reviewed`, to learn whether the owner approved it.

### Uploading large files

Base64 in JSON stops at 12MB. For bigger models and audio, send the file itself and submit the URL you get back:

```bash
URL=$(curl -s -X POST "$LOAR/v1/universes/$UNIVERSE/uploads?filename=ari-rigged.glb" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/octet-stream" \
  --data-binary @ari-rigged.glb | jq -r .url)
# → {"url":"https://…","bytes":48213344,"contentHash":"…","mimeType":"model/gltf-binary"}
```

- Up to 100MB a file. Each account may upload 1GB a day (UTC), across all universes.
- You need `universes.submit` and the right to submit to that universe.
- `filename` picks the stored type. Allowed: `png`, `jpg`, `jpeg`, `webp`, `gif`, `glb`, `gltf`, `fbx`, `obj`, `usdz`, `vrm`, `wav`, `mp3`, `ogg`, `flac`, `m4a`.
- An upload is not a submission. Nothing reaches the owner until you `POST …/submissions` with `"url": "<that url>"`.
- The URL is on LOAR's storage and does not expire, so it is the safest thing to submit. Upload once per file: uploading the same bytes twice counts against the daily allowance twice.

You can have 25 submissions waiting in one universe at a time. `GET /v1/universes/:id/submissions?status=pending` lists yours. `GET …/submissions/:subId` returns one, with `status` and `review` filled in once the owner decides; poll it, or subscribe to `submission.reviewed`. A submission that isn't yours (or, for the owner, isn't in the universe) is `404`. `DELETE …/submissions/:subId` withdraws one that has not been reviewed yet.

### What approval does

| Kind     | On approval                                                                                                          |
| -------- | -------------------------------------------------------------------------------------------------------------------- |
| `image`  | Added to the entity's reference sheet in that slot, so LOAR generations use it. Optionally becomes the portrait.     |
| `model`  | Becomes the entity's model if it has none, or if the owner says so. Otherwise it is listed under `model.alternates`. |
| `audio`  | `voice` becomes the entity's voice sample. Other roles are listed under `assets.audio`.                              |
| `entity` | The new character, place, or item is created in the universe.                                                        |

Every approved submission adds you to the entity's `contributors`.

## License offers

An owner can publish a standing license so a studio does not have to ask first. Each offer has a length (a number of days, or perpetual) and usage terms. Offers are free for now: paid licenses and royalty payments are switched off until card payments cover them.

```
GET  /v1/universes/:id/offers
```

```jsonc
[
  {
    "id": "6c0e…",
    "title": "Indie game license",
    "dealType": "LICENSE",
    "priceWei": "0", // always 0
    "durationDays": 365,
    "terms": { "commercial": true, "derivatives": true, "attribution": "required", "…": "…" },
    "termsSummary": "Commercial use allowed; changes and adaptations allowed; credit required. Covers: lore, images, models, animations, audio.",
    "active": true,
  },
]
```

To take one:

1. `POST /v1/universes/:id/licenses` with `{"offerId": "…"}`.
2. Your access becomes `license`. Accept the terms (they are the offer's terms, frozen on your license) and pull the manifest.

The server sets the end date from the offer. Taking it again before it ends adds a second license; access uses whichever runs longest.

`GET /v1/universes/:id/royalties` still lists royalty reports made in the past. New ones cannot be filed.

## Webhooks

Instead of polling, register an `https` endpoint and LOAR POSTs to it when something happens.

| Event                  | Who can subscribe | Sent when                                          |
| ---------------------- | ----------------- | -------------------------------------------------- |
| `submission.created`   | owner             | Someone submits work                               |
| `submission.withdrawn` | owner             | A submitter withdraws a pending submission         |
| `access.requested`     | owner             | Someone asks for a grant                           |
| `terms.accepted`       | owner             | Someone accepts usage terms                        |
| `license.purchased`    | owner             | Someone takes a license offer                      |
| `submission.reviewed`  | anyone            | Your submission was approved or rejected           |
| `grant.updated`        | anyone            | The owner approved, changed, or revoked your grant |

Owner events need a key with `universes.manage` and ownership of the universe when you register. Everyone else gets only events about their own account.

```bash
curl -s -X POST "$LOAR/v1/universes/$UNIVERSE/webhooks" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"url":"https://studio.example/loar-hook","events":["submission.reviewed"]}'
# → {"id":"whk_…","events":["submission.reviewed"],"active":true,…,"secret":"whsec_…"}
```

`secret` is shown once. Lost it? `PATCH …/webhooks/:hookId {"rotateSecret":true}` gives a new one, and the old one stops working at once. `POST …/webhooks/:hookId/test` sends a `ping` so you can check your receiver. Each account may have 5 webhooks on a universe.

Every delivery looks like this:

```jsonc
// Headers: X-Loar-Event: universe.submission.reviewed
//          X-Loar-Delivery: <same on every retry, use it to dedupe>
//          X-Loar-Timestamp: 1765531200
//          X-Loar-Signature: sha256=<hex>
{
  "event": "universe.submission.reviewed",
  "id": "evt_…",
  "type": "submission.reviewed",
  "universeId": "0xabc…",
  "test": false,
  "deliveredAt": "2026-12-12T10:00:00.000Z",
  "data": {
    "id": "…",
    "status": "approved",
    "review": { "appliedTo": "ent_ari", "note": "Love it" },
    "…": "…",
  },
}
```

`data` is the same object the matching API call returns: a submission, grant, license, royalty report, or for `terms.accepted` `{ wallet, basis, termsId, summary }`.

Check the signature before you trust a delivery: HMAC-SHA256 of `` `${timestamp}.${rawBody}` `` with your secret, and reject timestamps more than 5 minutes old.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, headers, secret) {
  const ts = headers['x-loar-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected =
    'sha256=' + createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const got = headers['x-loar-signature'] ?? '';
  return got.length === expected.length && timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}
```

Answer with any 2xx within 10 seconds. Anything else is retried 4 more times over about 5 minutes. After 25 deliveries in a row fail for good, the webhook is switched off (`active: false`, `disabledReason: "too_many_failures"`); `PATCH {"active":true}` turns it back on. `GET …/webhooks` shows how the last delivery went.

There is no event for canon edits made in the app. To track canon, poll the manifest with `If-None-Match`; it costs a `304` when nothing changed.

## Examples

### TypeScript

```ts
import { LoarClient } from '@loar/universe-sdk';

const brassport = new LoarClient({ apiKey: process.env.LOAR_API_KEY! }).universe(UNIVERSE);
const { license } = await brassport.access();
if (license.acceptRequired && !license.accepted) await brassport.acceptTerms(license.termsId!);
const res = await brassport.manifest();
if (!res.notModified) console.log(res.manifest.entities.length, 'entities');
```

See the [SDK README](../packages/universe-sdk/README.md) for submitting, licenses, and webhook verification.

### curl

```bash
export LOAR=https://api.loar.fun
export KEY=loar_…   # do not commit

# What can I do here?
curl -s "$LOAR/v1/universes/$UNIVERSE" -H "Authorization: Bearer $KEY"

# Read the terms, then accept them (assets are held back until you do)
TERMS=$(curl -s "$LOAR/v1/universes/$UNIVERSE" -H "Authorization: Bearer $KEY" | jq -r .license.termsId)
curl -s -X POST "$LOAR/v1/universes/$UNIVERSE/terms/accept" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d "{\"termsId\":\"$TERMS\"}"

# Pull the manifest, then re-check cheaply
curl -s -D headers.txt "$LOAR/v1/universes/$UNIVERSE/manifest" \
  -H "Authorization: Bearer $KEY" -o manifest.json
ETAG=$(grep -i '^etag:' headers.txt | cut -d' ' -f2- | tr -d '\r')
curl -s -o /dev/null -w '%{http_code}\n' "$LOAR/v1/universes/$UNIVERSE/manifest" \
  -H "Authorization: Bearer $KEY" -H "If-None-Match: $ETAG"   # 304 until canon changes

# Submit a model for an existing character
curl -s -X POST "$LOAR/v1/universes/$UNIVERSE/submissions" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"kind":"model","entityId":"ent_ari","url":"https://my-cdn.example/ari-lowpoly.glb",
       "title":"Ari, low-poly game body","rights":"original","credit":"Mina K."}'
```

### Unity (C#)

Load the GLBs with a glTF importer such as glTFast.

```csharp
using System.Collections;
using UnityEngine;
using UnityEngine.Networking;

public class LoarUniverseSync : MonoBehaviour
{
    public string apiOrigin = "https://api.loar.fun";
    public string universeId;
    // Load from your build pipeline's secret store. Never ship a key in a player build.
    public string apiKey;
    string etag;

    public IEnumerator Pull()
    {
        var req = UnityWebRequest.Get($"{apiOrigin}/v1/universes/{universeId}/manifest");
        req.SetRequestHeader("Authorization", $"Bearer {apiKey}");
        if (!string.IsNullOrEmpty(etag)) req.SetRequestHeader("If-None-Match", etag);
        yield return req.SendWebRequest();

        if (req.responseCode == 304) yield break; // canon unchanged
        if (req.result != UnityWebRequest.Result.Success) { Debug.LogError(req.downloadHandler.text); yield break; }

        etag = req.GetResponseHeader("ETag");
        var json = req.downloadHandler.text;
        // Parse with Newtonsoft or JsonUtility, then download each entity.assets.model.glbUrl
        // and each animation url, and import them as prefabs.
        System.IO.File.WriteAllText("Assets/Loar/manifest.json", json);
    }
}
```

### Godot 4 (GDScript)

```gdscript
extends Node

const API := "https://api.loar.fun"
@export var universe_id: String
var api_key := OS.get_environment("LOAR_API_KEY")  # keep it out of exported builds

func pull_manifest() -> void:
    var http := HTTPRequest.new()
    add_child(http)
    http.request_completed.connect(_on_manifest)
    http.request("%s/v1/universes/%s/manifest" % [API, universe_id],
        ["Authorization: Bearer %s" % api_key])

func _on_manifest(_result, code, _headers, body) -> void:
    if code != 200:
        push_error(body.get_string_from_utf8())
        return
    var manifest = JSON.parse_string(body.get_string_from_utf8())
    for e in manifest.entities:
        if e.assets and e.assets.model:
            print(e.name, " → ", e.assets.model.glbUrl)  # GLTFDocument can load it at runtime
```

## Owner actions

The owner page is in the app: open your universe and choose **Game & Artist API** in the sidebar (`/universe/:id/api`). It covers everything below.

Through the API, all of these need `universes.manage` (or a signed-in session) and ownership of the universe. They are tRPC procedures.

| Procedure                        | What it does                                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `universeApi.listSubmissions`    | Every submission to your universe (filter with `status`).                                                                                                                                                                                                                                                                          |
| `universeApi.reviewSubmission`   | `{ submissionId, decision: "approve" \| "reject", note?, setAsPortrait?, setAsPrimaryModel?, referenceSlot? }`                                                                                                                                                                                                                     |
| `universeApi.listGrants`         | Pending requests, active grants, and revoked grants.                                                                                                                                                                                                                                                                               |
| `universeApi.setGrant`           | `{ grantee: account ID, permissions: ["read"] \| ["read","submit"], expiresAt?: ISO, label?, terms? }`. Approves a pending request or invites an account directly. `terms` takes any of the usage-term fields; the rest keep their current values (or the defaults on a new grant). Changing terms makes the grantee accept again. |
| `universeApi.revokeGrant`        | `{ grantee }`. That account cannot reopen the request on its own.                                                                                                                                                                                                                                                                  |
| `universeApi.updateSettings`     | `{ publicRead?, publicAssets?, openSubmissions?, publicTerms? }`. `publicTerms: null` goes back to reference only.                                                                                                                                                                                                                 |
| `universeApi.listAcceptances`    | `{ wallet? }`. Who accepted which terms, and when, with the full terms each one agreed to.                                                                                                                                                                                                                                         |
| `universeApi.createOffer`        | `{ title, description?, dealType: "LICENSE" \| "BUY", priceWei: "0", durationDays?, terms? }`. Offers must be free for now.                                                                                                                                                                                                        |
| `universeApi.updateOffer`        | `{ offerId, …any offer field, active? }`. Applies to new licenses only. `active: false` withdraws it.                                                                                                                                                                                                                              |
| `universeApi.listLicenses`       | Every license taken.                                                                                                                                                                                                                                                                                                               |
| `universeApi.listRoyaltyReports` | Past royalty reports.                                                                                                                                                                                                                                                                                                              |

Defaults: `publicRead: true`, `publicAssets: false`, `openSubmissions: false`. So a public universe shows its canon to any key, keeps models and audio for people you let in, and only takes submissions from your team and the accounts you grant.

## Data

| Collection                                                 | Holds                                                                                                                                                                |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `universeApiGrants`                                        | One doc per universe and account, id `<universeId>__<wallet>`. Status `pending`, `active`, or `revoked`.                                                             |
| `universeApiSubmissions`                                   | Submissions and their review outcome. `metadataJson` holds `metadata` as text. Ids starting `idem_` came with an Idempotency-Key (sha256 of universe, account, key). |
| `universeApiTermsAcceptances`                              | One doc per universe, account, and termsId. A full copy of the accepted terms, the key used, and the time.                                                           |
| `universeApiOffers`                                        | License offers: length and terms.                                                                                                                                    |
| `universeApiRoyaltyReports`                                | Past royalty reports.                                                                                                                                                |
| `contentDeals` (`offerKind: "universe_api"`)               | Licenses taken from offers, each with a frozen copy of its terms. Only these count as a universe license.                                                            |
| `universeApiWebhooks`                                      | Webhook endpoints: url, events, audience, a nonce the secret is derived from, last delivery. No secrets.                                                             |
| `universeApiSandboxSubmissions`, `…Licenses`, `…Royalties` | Sandbox records, each with an `expiresAt` 7 days out. Set a Firestore TTL policy on that field to clean them up.                                                     |
| `universeApiUploadQuota`                                   | Bytes uploaded per account per UTC day.                                                                                                                              |
| `cinematicUniverses.gameApi`                               | The owner's settings, including `publicTerms`.                                                                                                                       |

Access also reads `universeTeamMembers` and `contentDeals`. The code is in `apps/server/src/services/universe-api/`, the router in `apps/server/src/routers/universeApi/`, and the REST mirror in `apps/server/src/routes/universe-api.ts`.
