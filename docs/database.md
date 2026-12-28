# Database Schema

## Overview

LOAR stores application data in **Firebase Firestore**, written by the server only.

## Firestore Collections

### `characters`

Individual character entries for cinematic universes.

| Field                         | Type           | Description                              |
| ----------------------------- | -------------- | ---------------------------------------- |
| `character_name`              | string         | Character display name                   |
| `collection`                  | string         | Collection name (e.g., "Nano Banana AI") |
| `token_id`                    | string         | Legacy identifier                        |
| `traits`                      | map            | `{ style, generated_with, seed, ... }`   |
| `rarity_rank`                 | number         | Rarity ranking                           |
| `rarity_percentage`           | number \| null | Rarity as percentage                     |
| `image_url`                   | string         | Character image URL                      |
| `description`                 | string         | Character description                    |
| `detailed_visual_description` | string \| null | Detailed visual description              |
| `created_at`                  | timestamp      | Creation time                            |
| `updated_at`                  | timestamp      | Last update time                         |

**Document ID:** Auto-generated (e.g., `nano-<timestamp>-<random>`)

### `eventWikis`

AI-generated wiki entries for events within a universe.

| Field              | Type             | Description                              |
| ------------------ | ---------------- | ---------------------------------------- |
| `universeId`       | string           | Parent universe ID                       |
| `eventId`          | string           | Event identifier                         |
| `wikiData`         | map              | Generated wiki content (structured data) |
| `videoUrl`         | string           | Source video URL                         |
| `eventTitle`       | string           | Event title                              |
| `eventDescription` | string           | Event description                        |
| `characterIds`     | string[] \| null | Referenced character IDs                 |
| `generatedBy`      | string           | AI model used (e.g., "gemini-2.5-pro")   |
| `tokensUsed`       | number           | Total tokens consumed                    |
| `inputTokens`      | number           | Input tokens                             |
| `outputTokens`     | number           | Output tokens                            |
| `costUsd`          | string           | Estimated cost in USD                    |
| `generatedAt`      | timestamp        | Generation time                          |
| `updatedAt`        | timestamp        | Last update time                         |

**Document ID:** `{universeId}-{eventId}`

### `cinematicUniverses`

One document per universe.

| Field                    | Type      | Description                                                                                                                                                                                                                 |
| ------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `address`                | string    | Universe ID (`0x` + 40 hex)                                                                                                                                                                                                 |
| `creator`                | string    | Owner's account ID                                                                                                                                                                                                          |
| `image_url`              | string    | Universe cover image URL                                                                                                                                                                                                    |
| `portrait_image_url`     | string?   | Optional portrait variant for tall cards                                                                                                                                                                                    |
| `description`            | string    | Universe description                                                                                                                                                                                                        |
| `hasPrivateSection`      | boolean   | Whether Creator's Room is enabled (default true)                                                                                                                                                                            |
| `accessModel`            | string    | `open` / `subscription`. Older documents may hold `token_gate` or `both`, which no longer open anything                                                                                                                     |
| `universeType`           | string    | `fun` (no monetization) / `monetized` (revenue-bearing)                                                                                                                                                                     |
| `isMultiSig`             | boolean   | Older universes only: once shared through a multi-signature wallet. `previousCreatorEoa` is the owner                                                                                                                       |
| `isHidden`               | boolean   | **Admin-set** soft-delete. Removes universe + content from public surfaces. See PRD-10                                                                                                                                      |
| `isPrivate`              | boolean   | **Owner-set** visibility toggle. Same public-removal effect as `isHidden`, but the owner retains full access to their own universe + content. See [moderation PRD §Universe-Level Visibility](prd-moderation-rights-ops.md) |
| `canonStylePackEntityId` | string?   | Pointer to the canon style_pack entity, if declared                                                                                                                                                                         |
| `created_at`             | timestamp | Creation time                                                                                                                                                                                                               |
| `updated_at`             | timestamp | Last update time                                                                                                                                                                                                            |

**Document ID:** Lowercase universe ID.

Universes made before the web2 move also carry fields such as `tokenAddress`, `mintTxHash` and `chainId`. Nothing reads them.

**Visibility enforcement:** Every public listing/read endpoint (`universes.*`, `gallery.*`, `entities.*`) calls `getExcludedUniverseIds({ viewerAddress })` once and filters results whose `universeId` is in the excluded set. A universe is excluded if `isHidden === true` OR (`isPrivate === true` AND viewer ≠ creator). `isHidden` is orthogonal to `isPrivate` — either one is enough to hide a universe. Both toggles write a `contentAuditLog` entry.
