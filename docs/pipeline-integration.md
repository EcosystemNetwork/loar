# Pipeline integration

LOAR is the canon wiki and generation studio at [loar.fun](https://loar.fun). This document is for a separate, headless YouTube pipeline (Python, its own xAI / ElevenLabs / ffmpeg box) that wants LOAR to stay the source of truth for who a character is, what a place looks like, and which art direction a channel uses.

One channel is one universe: ancient technology, what-if history, historical mysteries, ancient mythology. The bot creates that universe, fills it with canon, asks LOAR to compile each scene, generates the media itself (or optionally asks LOAR to), then writes the files back so the next episode inherits them.

The new surface is the `pipeline` tRPC router. It does not mint a token, deploy a contract, or change the web app. Browser sessions keep working. A key that does not have the `pipeline.studio` scope cannot call it.

## How consistency actually works

LOAR does not lock a face by reusing one global random seed. A seed is an optional integer some image models honor and most video models ignore. The stable result comes from sending the same three things on every shot: a canon text block, a style block, and a short list of reference images with explicit "do not drift" locks.

Those pieces already existed. The pipeline compiler calls them instead of inventing a second prompt format.

**Canon text.** Characters, places, factions, objects (`thing`), technologies, and lore are `entities` documents. There is no `artifact` kind. `buildGenerationContext` (`apps/server/src/services/wiki-context.ts`) turns them into a compact block: name, description, and the metadata fields that matter for a picture (`appearance`, `atmosphere`, `abilities`, and so on), plus relationships. For a scene with one subject the compiler uses that entity's block. For several subjects it uses the universe block and adds a `[SCENE CAST]` section so nobody in the shot is truncated out. The universe's own name and description are always the header.

**House rules.** `universeGenConfigs` holds a prompt prefix, suffix, negative prompts, DO/DONT lore rules, and extra reference URLs. The video generator already wraps user text with these. The compiler does the same.

**Art direction.** A `style_pack` entity stores a base preset name, a style sentence, keywords, a negative prompt, reference stills, and a strength from 0 to 1. `composeStyle` (`apps/server/src/services/style-pack.ts`) turns that into a prefix and a URL list. Strength `0` ignores the pack, `0.7` (the default) leads with it, under `0.5` it is appended as a light hint. Setting `canonStylePackEntityId` on the universe makes every compile pick that pack up unless the caller opts out. Moodboards merge the same way. Named look presets (`cinematic`, `noir`, …) and shot presets (`ecu`, `ls`, …) in `scene-controls` add camera and finish language around the whole prompt. That is the same helper the image and video forms use.

**Reference images and locks.** Each entity can carry a reference bundle (`entities.reference-bundle.ts`): up to three URLs in each of `character`, `outfit`, `prop`, `environment`, and `style`. Locks (`face`, `costume`, `colors`, `silhouette`) plus an `identityStrength` become a sentence such as "preserve the subject's exact face" for models that only accept text. Child entities inherit a parent's slots; the child's own slot wins. A visual descriptor holds a canonical appearance paragraph and pinned frames. The entity's `imageUrl` is the fallback portrait or establishing frame. The compiler flattens these into at most eight URLs. The first image of every entity is reserved, so a second character is not crowded out by extra angles of the first. Style-pack and gen-config images fill whatever room is left and are tagged `style`.

**What gets stored where.**

| Data                                                                      | Collection                                      | Written by                                         |
| ------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------- |
| Universe (name, premise, privacy, canon style id, pipeline seed / preset) | `cinematicUniverses`                            | `pipeline.createUniverse`, `pipeline.upsertCanon`  |
| Characters, places, factions, lore, style pack                            | `entities`                                      | `pipeline.upsertCanon`                             |
| Relationships                                                             | `entityRelations`                               | `pipeline.upsertCanon`                             |
| Prefix, negatives, DO/DONT rules                                          | `universeGenConfigs`                            | `pipeline.upsertCanon`                             |
| Episode + ordered scene list                                              | `episodes`                                      | `pipeline.createEpisode`                           |
| One timeline beat per scene (plot, cast ids, media urls)                  | `offChainNodes`                                 | `pipeline.createEpisode`, `pipeline.registerAsset` |
| Registered still / clip / voice                                           | `pipelineAssets`, and an unlisted `content` row | `pipeline.registerAsset`                           |

Media bytes are not copied into Firestore. The pipeline keeps an `https` URL (its own bucket, or a URL LOAR returned). When LOAR itself generates, the existing storage stack rehosts ephemeral provider URLs onto Pinata (IPFS), Lighthouse (Filecoin), or Firebase. Registering an asset through this API does not pin it and does not put it on the public gallery (`visibility: unlisted`).

Studio universes are `chainNamespace: "offchain"`, `universeType: "fun"`, and `isPrivate: true`. They have no token and no governance contract. The public homepage hides them. The wallet that owns the API key can still open `/universe/<id>` while signed in. The same procedures also work on an on-chain universe that key's wallet already administers.

Episodes created here stay drafts (`isCanon: false`) so they do not join the public episode rail. The timeline nodes inside the universe are marked canon, which only means "this is the main path of this private show," not "publish to the homepage."

## Auth

Mint a key while signed in as the wallet that should own the channels:

[loar.fun/settings/api-keys?tab=agents](https://loar.fun/settings/api-keys?tab=agents)

Tick **pipeline → studio**. Tick **generation → image** and **generation → video** only if this key should also spend LOAR renders (`pipeline.render` with `execute: true`). Copy the `loar_…` value once. It is stored as a SHA-256 hash. Revoke it on the same page.

Send it on every request:

```
Authorization: Bearer loar_global_…
```

`X-API-Key` is equivalent. A browser session cookie also works and is not scoped. Do not commit the key.

This is separate from the Provider keys tab on that same page. Provider keys are your fal / OpenAI / ElevenLabs secrets that LOAR uses when _it_ calls a model. The agent key is what the YouTube box uses to call LOAR.

## End-to-end, one channel

1. `pipeline.createUniverse` — name and premise for the channel. Optional `generationSeed` and `channel` label.
2. `pipeline.upsertCanon` — characters, places, factions, lore, relations, and the art direction, in one call. `clientKey` is your local id; the response maps it to a LOAR entity id. Reference URLs and locks (`face`, `costume`, …) go on the entity immediately.
3. `pipeline.createEpisode` — title plus an ordered list of scenes. Each scene becomes an off-chain timeline node. The response's `nodeId` is what later compiles and asset registration use.
4. For each scene, `pipeline.compileScene` with `nodeId` (or with `entityIds` and `sceneDescription`). Read `prompt`, `negativePrompt`, `seed`, and `referenceImages`.
5. Generate outside LOAR. Stills: xAI `grok-imagine-image-2.0`, passing `referenceImages` whose `role` is `character` or `outfit` as character refs and `environment` as the setting. Clips: `grok-imagine-video-1.5` (or lite), about 5 seconds, same refs. Voice: ElevenLabs, using the character description (and `metadata.voiceSampleUrl` once a take has been registered).
6. `pipeline.registerAsset` for each file. A still is appended to that entity's reference bundle and pinned on its visual descriptor, so compile #2 returns it. A clip sets the scene node's `videoUrl` and appends an episode clip. A voice take sets `metadata.voiceSampleUrl` and the clip's `audioUrl` when the clip already exists.
7. The next episode repeats from step 3. Do not resend the style bible; it is already the universe's canon style pack.

`clientToken` (8–128 chars, `[A-Za-z0-9_-]`) on create, upsert, episode, and register replays the stored response. A replay after a _partial_ upsert returns that partial body, including per-row `error`s. Retry the failed `clientKey`s with a new token. Two concurrent calls with the same token can both write.

## HTTP shape

Procedures are tRPC with no transformer. Production origin is `https://api.loar.fun`. Locally the server listens on `PORT` (default `3000`).

A single call does **not** use a `json` wrapper.

- Mutations: `POST /trpc/<procedure>` with the input object as the raw JSON body.
- Queries: `GET /trpc/<procedure>?input=` plus that same object, URL-encoded.
- Success: `{"result":{"data": <output>}}`.
- Failure: `{"error":{"message":"...","code":-32600,"data":{"code":"BAD_REQUEST",...}}}`.

```bash
curl -s -X POST "$LOAR_API_ORIGIN/trpc/pipeline.compileScene" \
  -H "Authorization: Bearer $LOAR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"universeId":"studio_…","nodeId":1,"shotId":"ls"}'
```

The browser uses batched calls (`POST /trpc/<procedure>?batch=1`). A headless client should use the single-call shape above.

| Procedure                 | Kind     | What it does                                                                        |
| ------------------------- | -------- | ----------------------------------------------------------------------------------- |
| `pipeline.createUniverse` | mutation | Private off-chain universe. Returns `id` and `canonStylePackEntityId` (null).       |
| `pipeline.getUniverse`    | query    | One universe the caller administers.                                                |
| `pipeline.listUniverses`  | query    | Universes whose creator is this key's wallet.                                       |
| `pipeline.upsertCanon`    | mutation | Bulk entities, relations, style pack, lore rules, seed.                             |
| `pipeline.listCanon`      | query    | Entities, including `clientKey` when the pipeline created them, and reference URLs. |
| `pipeline.createEpisode`  | mutation | Episode plus one timeline node per scene.                                           |
| `pipeline.getEpisode`     | query    | Episode, scenes, and clips.                                                         |
| `pipeline.listEpisodes`   | query    | Episodes in the universe.                                                           |
| `pipeline.compileScene`   | mutation | Prompt, negative, seed, reference images, locks. No provider call.                  |
| `pipeline.uploadAsset`    | mutation | Store base64 bytes and return a public https URL. Max 12MB decoded.                 |
| `pipeline.registerAsset`  | mutation | Attach a still, clip, or voice (https URL or base64) to canon and the scene.        |
| `pipeline.deleteUniverse` | mutation | Delete an off-chain `studio_` universe the caller owns, and its canon and scenes.   |
| `pipeline.render`         | mutation | Compile, and if `execute` is true run LOAR's image or video router.                 |

`compileScene` input (all optional except `universeId`, and you need either `sceneDescription` or a `nodeId` whose plot is set):

```json
{
  "universeId": "studio_…",
  "nodeId": 1,
  "sceneDescription": "optional override of the node plot",
  "entityIds": ["entity id"],
  "styleStrength": 0.7,
  "useCanonStyle": true,
  "stylePresetId": "cinematic",
  "shotId": "ls",
  "seed": 7
}
```

`referenceImages[]` is `{ url, role, entityId, entityName, source }`. `role` is `character | outfit | prop | environment | style`. `source` says whether it came from the reference bundle, the visual descriptor, the portrait, the style pack, or the gen config.

`registerAsset` input: `universeId`, `kind` (`still | clip | voice`), and either `url` (public https, not a loopback or private address) or `dataBase64` plus `filename` and `mimeType`. Optional `entityIds`, `referenceSlot`, `episodeId`, `nodeId`, `title`, `prompt`, `model`, `setAsPortrait`.

`locks` may include any subset of `face`, `costume`, `colors`, `silhouette`. Omitted keys are stored as false. Sending only `{"face": true}` is valid.

`listCanon` returns `clientKey` for entities created through `upsertCanon` (stored as `metadata.pipelineClientKey`). `createUniverse` returns `canonStylePackEntityId: null` until a style pack is saved.

### Entity kinds

Use these `kind` values. There is no `artifact` kind; a relic or weapon is `thing`, a device or technique is `technology`.

`person`, `place`, `thing`, `faction`, `event`, `lore`, `species`, `vehicle`, `technology`, `organization`, `moodboard`, `style_pack`.

### Relations

`type` on `upsertCanon.relations` is one of:

`allied_with`, `enemy_of`, `member_of`, `located_in`, `created_by`, `owns`, `related_to`, `appears_in`, `rules`, `uses`.

### Uploading private files

`registerAsset` rejects URLs the server cannot fetch, including private Google Drive links. Upload the bytes instead:

```python
import base64
uploaded = trpc("pipeline.uploadAsset", {
    "filename": "zeus.png",
    "mimeType": "image/png",
    "dataBase64": base64.b64encode(open("zeus.png", "rb").read()).decode(),
})
# uploaded["url"] is public https. Pass it as a reference or to registerAsset.
```

`registerAsset` also accepts `dataBase64` in place of `url` and performs that upload itself. Decoded size limit is 12MB. Larger clips should be hosted at a public https URL.

### Deleting a channel universe

`pipeline.deleteUniverse` with `{ "universeId": "studio_…" }` removes that off-chain studio universe and the entities, relations, scenes, episodes, and pipeline assets stored on it. It refuses any universe that is not `chainNamespace: "offchain"` with an id starting `studio_`. The caller must own it.

## Example

```python
import json
import os
import urllib.parse
import urllib.request

API = os.environ["LOAR_API_ORIGIN"].rstrip("/")  # https://api.loar.fun
KEY = os.environ["LOAR_API_KEY"]  # loar_…  — do not commit


def trpc(procedure: str, payload: dict, *, query: bool = False):
    raw = json.dumps(payload)
    if query:
        qs = urllib.parse.urlencode({"input": raw})
        req = urllib.request.Request(
            f"{API}/trpc/{procedure}?{qs}",
            headers={"Authorization": f"Bearer {KEY}"},
        )
    else:
        req = urllib.request.Request(
            f"{API}/trpc/{procedure}",
            data=raw.encode(),
            headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"},
            method="POST",
        )
    with urllib.request.urlopen(req) as res:
        envelope = json.load(res)
    if "error" in envelope:
        raise RuntimeError(envelope["error"])
    return envelope["result"]["data"]


# 1. One universe per channel.
universe = trpc(
    "pipeline.createUniverse",
    {
        "name": "Ancient Mythology",
        "description": "A single pantheon. Gods, monsters, and places recur across episodes and must stay visually identical.",
        "channel": "ancient-mythology",
        "generationSeed": 7,
        "clientToken": "ex-uni",
    },
)
uid = universe["id"]

# 2. Canon, including art direction. clientKey is local; id is LOAR's.
canon = trpc(
    "pipeline.upsertCanon",
    {
        "universeId": uid,
        "clientToken": "ex-canon",
        "generationSeed": 7,
        "style": {
            "name": "Bronze age stone",
            "basePreset": "painterly",
            "stylePrompt": "weathered marble, warm bronze, oil-painted light, no modern materials",
            "negativePrompt": "plastic, cartoon, photography of real people",
            "styleKeywords": ["marble", "bronze", "chiaroscuro"],
            "presetId": "cinematic",
            "defaultStrength": 0.8,
            "promptPrefix": "ancient Mediterranean, bronze age",
        },
        "loreRules": [
            {"type": "DO", "rule": "gods are taller than mortals and wear period cloth"},
            {"type": "DONT", "rule": "no modern clothing, text, or logos"},
        ],
        "entities": [
            {
                "clientKey": "zeus",
                "kind": "person",
                "name": "Zeus",
                "description": "King of the Olympians. Silver beard, laurel crown, white himation with a gold hem.",
                "metadata": {
                    "role": "sky god",
                    "appearance": "silver beard, laurel crown, white himation, gold hem",
                },
                "references": [
                    {"url": "https://cdn.example.com/zeus-face.jpg", "slot": "character"},
                    {"url": "https://cdn.example.com/zeus-robe.jpg", "slot": "outfit"},
                ],
                "locks": {"face": True, "costume": True, "colors": True},
                "identityStrength": 0.9,
            },
            {
                "clientKey": "olympus",
                "kind": "place",
                "name": "Olympus",
                "description": "A limestone peak above a wine-dark sea, colonnades cut into the rock.",
                "metadata": {"placeType": "sacred mountain", "atmosphere": "cold wind, high sun, marble dust"},
                "references": [{"url": "https://cdn.example.com/olympus.jpg", "slot": "environment"}],
            },
        ],
        "relations": [
            {"sourceClientKey": "zeus", "targetClientKey": "olympus", "type": "located_in", "description": "Zeus rules from the peak"},
        ],
    },
)
ids = {row["clientKey"]: row["id"] for row in canon["entities"] if row.get("id")}

# 3. One video, two scenes, in order.
episode = trpc(
    "pipeline.createEpisode",
    {
        "universeId": uid,
        "title": "Why the sky was split",
        "description": "Episode 1",
        "clientToken": "ex-ep",
        "scenes": [
            {
                "clientKey": "s1",
                "title": "The peak",
                "description": "Zeus stands on the Olympus colonnade and raises one hand. Clouds start to turn.",
                "entityIds": [ids["zeus"], ids["olympus"]],
            },
            {
                "clientKey": "s2",
                "title": "The strike",
                "description": "A single bolt leaves his hand and splits the cloud bank over the bay.",
                "entityIds": [ids["zeus"], ids["olympus"]],
            },
        ],
    },
)

# 4. Compile scene 1. Send prompt + referenceImages to grok-imagine yourself.
scene = next(s for s in episode["scenes"] if s["clientKey"] == "s1")
compiled = trpc(
    "pipeline.compileScene",
    {"universeId": uid, "nodeId": scene["nodeId"], "shotId": "ls"},
)
# compiled["prompt"], compiled["negativePrompt"], compiled["seed"]
# compiled["referenceImages"] -> [{url, role, entityId, entityName, source}, ...]
# still_url = grok_imagine_image(compiled)
# clip_url = grok_imagine_video(compiled, seconds=5)
# voice_url = elevenlabs(script, voice_for(ids["zeus"]))

# 5. Write the files back so episode 2 inherits Zeus's face and the mountain.
# trpc("pipeline.registerAsset", {
#     "universeId": uid,
#     "kind": "still",
#     "url": still_url,
#     "entityIds": [ids["zeus"]],
#     "referenceSlot": "character",
#     "nodeId": scene["nodeId"],
#     "model": "grok-imagine-image-2.0",
#     "clientToken": "ex-still",
# })
# trpc("pipeline.registerAsset", {
#     "universeId": uid, "kind": "clip", "url": clip_url,
#     "nodeId": scene["nodeId"], "episodeId": episode["episodeId"],
#     "model": "grok-imagine-video-1.5",
# })
# trpc("pipeline.registerAsset", {
#     "universeId": uid, "kind": "voice", "url": voice_url,
#     "entityIds": [ids["zeus"]], "nodeId": scene["nodeId"],
# })
```

The same call as curl:

```bash
curl -s -X POST "$LOAR_API_ORIGIN/trpc/pipeline.compileScene" \
  -H "Authorization: Bearer $LOAR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"universeId":"studio_…","nodeId":1,"shotId":"ls"}'
```

## Optional: let LOAR render

`pipeline.render` is `compileScene` plus, when `execute` is true, the existing `image.generate` or `generation.generate` procedure. The inner call is told not to apply wiki context, the style pack, or the reference bundle again, because the prompt and the URL list are already compiled. `universeId` is not forwarded into that inner call for the same reason (the video router would prepend the gen-config prefix a second time). Tag the file back onto the universe with `registerAsset`.

```json
{
  "universeId": "studio_…",
  "nodeId": 1,
  "kind": "still",
  "execute": true,
  "modelId": "grok-imagine-image"
}
```

If the compiled scene has reference images and `modelId` is `grok-imagine-image`, the call is sent as `grok-imagine-edit` so those URLs are actually used. `grok-imagine-image` is text-to-image only.

`kind: "clip"` uses the video router. The first reference image is the image-to-video start frame. LOAR does not host `grok-imagine-video`; video models are Veo, Sora, Kling, Seedance, Wan, and the rest of the catalog in [docs/ai-models.md](ai-models.md). A video job is often queued (`status: "queued"`, `streamUrl`) rather than returned inline, so `assetUrl` is null until the job finishes. Five seconds is the default duration. The router accepts 1–20 seconds; individual models only accept some of those values.

This path spends the **owner's** provider quota. Add the provider key under Settings → API keys → Provider keys (a fal key for Grok Imagine image/edit). Dispatch is BYOK: there is no platform key fallback. The key also needs `generation.image` or `generation.video`.

For the YouTube box, the intended path is compile externally and register. Use `render` when you want LOAR's model router and its storage instead of calling xAI yourself.

## What the owner has to set

Nothing new is committed. The server this router ships in already needs its existing environment (`FIREBASE_SERVICE_ACCOUNT` or `FIREBASE_SERVICE_ACCOUNT_PATH`, `SIWE_JWT_SECRET`, `PORT`, and `USER_SECRETS_MASTER_KEY` if provider keys are stored). See `apps/server/.env.example`.

On the YouTube machine:

| Variable             | Where it is used                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `LOAR_API_KEY`       | The `loar_…` agent key. Scope `pipeline.studio`. Add `generation.image` / `generation.video` only for `render`. |
| `LOAR_API_ORIGIN`    | `https://api.loar.fun`, or `http://127.0.0.1:3000` against a local server.                                      |
| `XAI_API_KEY`        | The bot's own stills and 5s clips. Not read by LOAR.                                                            |
| `ELEVENLABS_API_KEY` | The bot's own voice-over. Not read by LOAR unless you separately call LOAR's voice router.                      |

No wallet seed, chain RPC, or token contract is required for this flow.

## What to deploy

Two things have to go out together. The server change is what stops episode creation from 500ing if the index is not ready yet. The index is what the older timeline query (`orderBy nodeId desc`) still wants.

1. Redeploy the API server (Railway service that serves `api.loar.fun`) from this commit so `pipeline.createEpisode`, `pipeline.compileScene`, `pipeline.uploadAsset`, and `pipeline.deleteUniverse` are the new code.
2. Deploy the Firestore indexes. `firestore.indexes.json` now includes `offChainNodes` on `universeId ASC, nodeId DESC` in addition to the existing `universeId ASC, nodeId ASC` entry. From the repo root, with credentials for the `loar-db` project:

```bash
firebase deploy --only firestore:indexes --project loar-db
```

Index builds are asynchronous. `firebase firestore:indexes --project loar-db` shows whether they are ready. Episode creation does not wait on that build: it numbers scenes from a single-field `universeId` scan plus the `offChainNodeCounters` document, and it stores each new scene at `offChainNodes/{universeId}__{nodeId}` so later reads are point gets.

## Limits

**Rate.** Every call counts toward the key's `rateLimitPerMinute` (the create form defaults to 60). That counter is in memory on each server process. There is also a blanket 300 requests/minute per IP. `pipeline.render` adds 10 requests/minute per IP, and an in-flight cap of 16 jobs per key (64 if the key is an `mcp_server` relay). Compile, canon, and asset registration are not in the AI tier. The 60/minute and 200/day wallet ceilings on AI routes apply to browser JWTs, not to a `loar_` key.

**Batch size.** 40 entities and 40 relations per `upsertCanon`. 40 scenes per episode. 12 entities in one `compileScene`. 8 reference images returned. 3 stored URLs per reference slot. 8 pinned visual-descriptor frames (creator-pinned frames are kept when the cap is hit). 200 clips on an episode. Scene text is capped at 8,000 characters; the sanitizer used by the generators caps the final prompt at 10,000 and strips line-leading prompt-injection phrases only.

**Money.** `compileScene`, universe, canon, episode, and `registerAsset` do not call a model. `pipeline.render` does.

| Model                | Provider path                           | Provider cost                     | Notes                                                           |
| -------------------- | --------------------------------------- | --------------------------------- | --------------------------------------------------------------- |
| `grok-imagine-image` | fal `xai/grok-imagine-image`            | $0.05 / image                     | Text only. Supports a seed.                                     |
| `grok-imagine-edit`  | fal `xai/grok-imagine-image/edit`       | $0.05 / image                     | Image-to-image. This is what a still with references uses.      |
| Video catalog        | Veo, Sora, Kling, Seedance, Wan, others | cents to several dollars per clip | See [docs/pricing.md](pricing.md). No Grok video model in LOAR. |

Listed fiat prices in `docs/pricing.md` include LOAR's margin on top of the provider cost. Credit balance no longer blocks a generation (the ledger clamps at zero). Video render still has to pass the generation kill switch and the monthly spend cap. Image render does not check that cap. Failed provider calls surface as normal tRPC errors; a missing provider key is `NoKeyAvailableError` ("add a key for this provider").

**Other.** Reference and asset URLs must be `https` and must pass the server's SSRF check (no loopback, link-local, or private ranges). Idempotency records live in `pipelineIdempotency` until you delete them. This API does not publish an episode to the public rail, pin files to IPFS, or run ffmpeg.
