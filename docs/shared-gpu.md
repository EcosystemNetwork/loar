# Shared GPUs (invite-only trial)

Members with a connected GPU can render other members' clips and be paid for it.
**Off by default.** Connecting a GPU and the agent are described in
[own-gpu.md](own-gpu.md).

## Turn it on

| Variable                            | Default  | Meaning                                                                                       |
| ----------------------------------- | -------- | --------------------------------------------------------------------------------------------- |
| `GPU_COMMUNITY_ENABLED`             | `false`  | The switch. Restart the server after changing it                                              |
| `GPU_COMMUNITY_HOST_SHARE_PERCENT`  | `80`     | Host's share of each clip. LOAR keeps the rest                                                |
| `GPU_COMMUNITY_PRICE_480P_USD`      | `0.0125` | Price of one clip                                                                             |
| `GPU_COMMUNITY_PRICE_720P_USD`      | `0.025`  | Price of one clip. Also update `shared-wan-t2v` in registry                                   |
| `GPU_COMMUNITY_STORYBOARD_SHOT_USD` | unset    | What LOAR pays a host per storyboard shot, up to `0.10`. Unset: no storyboards on shared GPUs |

It also needs `REDIS_URL`, a configured CSAM scanner (without one, production
rejects every clip), and `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` for card
top-ups. The webhook must receive `payment_intent.succeeded`, `charge.refunded`
and `charge.dispute.created`.

Turning it off stops new orders and claims. Clips already being rendered finish;
waiting ones are refunded at their 2-hour deadline. Reports and payouts keep
working.

## Run the trial

Everything is at `/admin/gpu`.

1. A member asks to join in **Settings → My GPU**. Approve them.
2. They add the fast model file (below), tick "Render other people's clips" on a
   GPU, and run `loar gpu start`.
3. Creators add balance by card, or you add it, then pick **Wan 2.2 (Shared GPU)**.
4. Creators can report a bad clip for 7 days. Refund it, or release the pay.
5. After 7 days the amount shows as owed. Collect a W-9 or W-8BEN and run a
   sanctions check, tick both boxes, send the money yourself, then enter its
   reference. See [compliance-kyc-aml.md](compliance-kyc-aml.md).

"Mark as paid" only records a payment. It never sends one.

## The fast model

Shared clips use Wan 2.2 5B with the FastWan add-on, which needs 3 steps instead
of 20. Hosts need one more file in `ComfyUI/models/loras/`:
`Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors` (660 MB, Apache 2.0).
`loar gpu check` says if it is missing.

Measured on an RTX 3080 Ti Laptop (16 GB), 5-second clips:

| Size | Standard | Fast  | Host earns per hour at default prices |
| ---- | -------- | ----- | ------------------------------------- |
| 480p | 595s     | 102s  | $0.35                                 |
| 720p | 1633s    | ~250s | $0.29                                 |

That is before electricity, and only while there are clips to render.

## More models: the studio

Creators can also order images, songs and other video models at `/gpu-studio`.
Each model runs only on GPUs that have its files, so a job always goes to a
machine that can make it. The list lives in `apps/cli/src/gpu-models.ts` (files,
SHA-256s, card size and the graph) and `apps/server/src/services/gpu-agent/models.ts`
(prices and what creators may ask for); `gpu-models.test.ts` keeps them in step.

| Model         | Makes                       | Default price           | Licence    |
| ------------- | --------------------------- | ----------------------- | ---------- |
| FLUX.2 klein  | ~1 MP images, optional 4x   | $0.003 (+$0.002 for 4x) | Apache 2.0 |
| Z-Image Turbo | ~1 MP images, optional 4x   | $0.004 (+$0.002 for 4x) | Apache 2.0 |
| Wan 2.1 small | 5-second 480p clips, 16 fps | $0.008                  | Apache 2.0 |
| Wan 2.2 fast  | 5-second 480p/720p clips    | $0.0125 / $0.025        | Apache 2.0 |
| ACE-Step 1.5  | Songs, 10s to 4 min         | $0.004 per 30 seconds   | Apache 2.0 |

Upscaling uses Real-ESRGAN x4 (BSD). Override any price with
`GPU_COMMUNITY_PRICE_<KEY>_USD`, where the keys are `FLUX2_KLEIN_IMAGE`,
`Z_IMAGE_IMAGE`, `UPSCALE`, `WAN21_480P`, `480P`, `720P` and `MUSIC_PER_30S`.

Only models marked `tested` are offered. Set `GPU_COMMUNITY_UNTESTED=true` to
offer the rest, for example on a staging server. Uploads are checked against the
order: a PNG of the right size (4x if upscaled), an MP3 within 2 seconds of the
length paid for, or an MP4 of the right size and length. Studio orders have no
generation record: their result URL is stored on the `gpuJobs` document, whose
id starts with `media_`.

Not offered, because of their licences: LTX-2 (paid licence above $10M revenue),
HunyuanVideo 1.5 (excludes the EU, UK and South Korea), Stable Audio Open.

## 3D storyboards

Hosts can also render boards made at `/storyboard`. They need an NVIDIA card and
`loar gpu blender install`; ComfyUI is optional.

- **LOAR pays, not the creator.** The host earns the per-shot rate for the whole
  board, with the same 7-day hold and payout steps. The creator's price is $0.
- **The creator opts in per board.** Revisions keep the choice. The host can read
  the scene, so boards from private universes and scenes with blocked words are
  never sent.
- **Order:** the creator's own GPU, then a shared one, then LOAR's render server.
  If the host fails, goes offline or has not started within a minute, the server
  takes over and the host earns nothing.
- Every panel must be the right size and pass the content scan. Without a scanner
  in production, no board goes to a shared GPU.
- LOAR pays for boards that cost their creator nothing, so a host with a second
  account could order from themselves. Vet hosts, and check for one creator behind
  most of a host's earnings before paying.

## What hosts can control

Set per GPU in **Settings → My GPU**; the server enforces them when a clip is
handed out. A clip already rendering always finishes.

| Setting      | Effect                                                              |
| ------------ | ------------------------------------------------------------------- |
| When         | Share any time, or between set hours in the host's own time zone    |
| Largest clip | 480p only, or up to 720p                                            |
| Per day      | Stop after this many shared clips, counted from the host's midnight |

A GPU also stops getting shared clips by itself:

- while ComfyUI is running the host's own work (their own LOAR clips still queue);
- after 3 shared clips in a row fail. The host is notified, sees the last error,
  and presses "Try again".

A creator can't order a size that no available GPU accepts right now.

The same page shows what each clip earned, when it can be paid, every payout and
its reference, and pay per hour of rendering. Hosts are notified when they are
approved or suspended, when a report on their clip is decided, and when a payout
is recorded. `loar gpu status` prints the totals; `GET /api/gpu/host` with the
agent token returns them as JSON.

After each shared clip the agent clears the prompt from ComfyUI's history and
deletes that one file from `output/loar`
([gpu-cleanup.ts](../apps/cli/src/gpu-cleanup.ts)). If it can't tell where the
folder is, for example when ComfyUI was started with a relative path, it asks the
host to delete the file. A dishonest host could still keep a copy.

## Money

Amounts are integer micro-dollars. Price and share are fixed when a clip is
ordered.

```
order ──► hold the price
            ├─ clip stored ──► host earns their share (7-day hold ─► owed ─► paid)
            │                    └─ reported ─► refunded, or released to the host
            └─ failed, cancelled, or 2 hours pass ──► full refund
```

- A hold, and its settlement or refund, happen in the same Firestore transaction
  that creates or ends the job (`closeJob` in `services/gpu-agent/store.ts`).
- `gpuLedger` is append-only. An event's id is its document id, so replaying it
  fails instead of paying twice. A user's `available` balance always equals the
  sum of their ledger lines.
- A card refund or dispute takes the balance back and may leave it negative,
  which blocks new clips. Hosts keep what they earned; LOAR carries that loss.
- Balance can be spent on clips only. There is no withdrawal.

## Who can run what

- A clip goes only to an approved host's opted-in GPU, never to its own creator's.
  A host's own clips run first.
- If a host fails, a different host tries, up to 3 attempts in total.
- Clips take text prompts only. Images, cast, linked entities and private universes are
  refused, because **the host can read the prompt and keep the clip**. Creators
  are told this on the My GPU page and on the model itself.
- Prompts pass a word filter for sexual and graphic content, and every finished
  clip passes the CSAM gate. The filter is a floor, not moderation.
- A clip must have the size and length that was ordered before it is paid for.

## Known limits

- LOAR can't prove a clip came from the prompt or model that was asked for.
  Approval, reports and the 7-day hold are the defence, so keep hosts to people
  you can vet.
- A creator who cancels mid-render pays nothing, and the host loses that time.
- Render times come from the host's machine, so pay per hour is only a guide.
- No automatic payouts, tax reporting, or host ratings.
