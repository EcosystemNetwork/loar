# Credits (hybrid BYOK + credits)

Models run free on a user's own provider keys: BYOK jobs are never charged,
never refunded and pay no fee. The 35% is a platform fee only for running
inference on LOAR's keys. A user without a key for a
provider can run on LOAR's server key instead and pay in credits.

Off by default. Nothing changes until `CREDITS_ENABLED=true` is set.

## Turning it on

1. Set `CREDITS_ENABLED=true` on the API server.
2. Set the server key for each provider you want to offer, for example
   `FAL_KEY`, `GOOGLE_API_KEY`, `BYTEDANCE_API_KEY`, `ELEVENLABS_API_KEY`,
   `OPENAI_API_KEY`, `POLLO_API_KEY`. The full list is `serverPoolEnvVar` in
   `apps/server/src/services/provider-keys/registry.ts`. A provider without one
   stays BYOK-only.
3. Connect a payment provider so users can buy credits. There is none now:
   `purchaseAvailable()` in `services/platformConfig.ts` keeps buying off, and
   users can only spend credits they were given.

## Pricing: LOAR takes 35%

All in `apps/server/src/services/credits/pricing.ts`:

- One credit sells for **$0.01** in every package (Starter 100 = $1.00 …
  Enterprise 20,000 = $200). Packages have no bonus credits: a bonus is a
  discount that would eat the 35%.
- A job costs **provider cost × 1.35**, in credits, rounded **up**:
  `ceil(providerCostUsd × 1.35 / 0.01)`. $1.00 of provider spend → 135 credits →
  user pays $1.35, LOAR keeps $0.35.
- Every registry (video, image, editing, audio, TTS, LLM, transcription, 3D),
  the route-level helpers and the `platformConfig` defaults derive from it.
- `credits-pricing.test.ts` fails if any model's credit price leaves LOAR under
  35%.
- A universe's `creditMultiplier` can only raise video prices, never lower them.

Admin overrides: a `fiatMargin` / `loarMargin` saved in Firestore
`platformConfig/fees` (admin → ops) beats the 1.35 default for routes that read
it (voice, scene audio, dubbing, audio, 3D). Firestore `creditPackages` with
`active: true` replace the default packages. Check both before turning credits
on. Subscriptions are fine: every plan costs more than its credits are worth at
$0.01.

## Who pays

| Situation                                  | Charged | Key used          |
| ------------------------------------------ | ------- | ----------------- |
| User has their own key for the provider    | No      | Theirs            |
| No own key, credits on, LOAR has a key     | Yes     | LOAR's            |
| No own key, credits off or LOAR has no key | No      | None ("add key")  |
| Own GPU (`comfyui`) or shared GPU          | No      | n/a (GPU balance) |
| Route not opted in (see below)             | No      | Theirs only       |

A short balance fails with FORBIDDEN, message "Insufficient credits…", and
`data.insufficientCredits` in the tRPC error. The web shows a "Buy credits"
toast; the MCP client reports `INSUFFICIENT_CREDITS`.

## Routes that charge

Priced from provider cost and every provider call happens inside the
reservation:

- Video: `generation.generate` (inline and queue worker)
- Script to Episode: `episodes.generateFromScript`, one reservation per clip.
  `episodes.quoteScript` returns the price first. A clip is charged when it is
  delivered; failed clips are refunded, and a clip in progress when the server
  restarts is refunded and made again. Each reshoot is charged as another clip.
  Only models with a per-second price (`pricedDurationSec`) can be paid in
  credits here, because flat prices can be below cost for long clips.
- Image: `image.generate`
- Speech: `tts.synthesize`
- Voice: `voice.synthesize`, `soundEffect`, `designVoice`, `cloneVoice`, `modify`
- Scene audio: `sceneAudio.designVoice`, `generateDialogue`, `generateSFX`,
  `generateMusic`, `createSoundNode`
- Dubbing: one line (`dubbing.generateLine` / `generateAll`)
- Editing: `editing.upscale`, `interpolate`, `restyle`, `inpaint`,
  `removeBackground`, `extend`, `relight`

Still BYOK-only (they reserve without `creditsPayable: true`):

- **Async, polled outside the reservation:** 3D (`threed.*`), Tripo worlds,
  multilingual dubbing, character pipeline. They must store the reservation id
  and wrap the poll in `resumePaidScope` before opting in, or a user would pay
  and then fail to get the result.
- **Flat legacy prices with no provider cost behind them:** lip-sync
  (`lipsync.*`, `sceneAudio.lipSync`), cutdown, talking scene. Opting in could
  sell below cost (fal bills lip-sync by clip length). Price them from provider
  cost first.
- Captions (calls `reserve` directly, not `withReservation`).

## No credits from nothing

BYOK-era code used to refund credits it never took: 3D, multilingual dubbing
and character pipeline failure refunds, `jobs.cancel`, the old video cancel
branch, `image.generateCharacter` / `generateImage` / `editImage` /
`imageToImage` / `analyzeCharacter`, `generateControlled`, outpaint and LoRA.
Those now move no balance. Refunds only ever go through a paid reservation
(`creditsPaid: true` + `creditReservationId` on the record).

## How it works

`apps/server/src/services/credits/`

- `reserve()` checks for the user's own key itself (the `byok` argument is
  ignored). When it charges, it debits `userCredits/{uid}` in a transaction,
  writes `creditReservations/{id}` (pending) and a `creditTransactions` spend
  row. BYOK jobs get a synthetic `byok_…` id that nothing else touches.
- `withReservation()` runs the work in the **paid scope** (AsyncLocalStorage),
  then reconciles to the actual cost or refunds in full if it throws.
- `resolveProviderKey()` (`provider-keys/dispatcher.ts`) returns LOAR's server
  key only inside a paid scope for the same user. With no reservation there is
  no server key, so a route that was missed fails safe as BYOK-only.
- Queued video stores `creditReservationId` on the job and the
  `videoGenerations` record. The worker re-enters the scope with
  `resumePaidScope` (checks the reservation: same user, not settled, under 24
  hours old). `finalizeGenerationFailure` refunds it. A user
  cancel does not: the cancel routes settle the reservation as charged.
- Refunds write `type: 'refund'` rows to `creditTransactions`, shown on
  `/credits`. A refund that fails is logged to `failedRefunds`.

Tests: `apps/server/src/__tests__/credits-hybrid.test.ts` (Firestore emulator).
