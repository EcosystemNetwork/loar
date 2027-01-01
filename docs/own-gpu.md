# Own-GPU generation

Render LOAR video on your own graphics card. No API key, no per-clip cost. Only
your own jobs are sent to your machine, unless you join the shared-GPU trial
([shared-gpu.md](shared-gpu.md)), which is off by default.

## Set up

You need [ComfyUI](https://github.com/comfyanonymous/ComfyUI), about 16 GB of
video memory, Node 20.3+, and these files in `ComfyUI/models/`:

| Folder             | File                                     |
| ------------------ | ---------------------------------------- |
| `diffusion_models` | `wan2.2_ti2v_5B_fp16.safetensors`        |
| `text_encoders`    | `umt5_xxl_fp8_e4m3fn_scaled.safetensors` |
| `vae`              | `wan2.2_vae.safetensors`                 |

1. Start ComfyUI, then run `loar gpu start`.
2. Your browser opens. Log in, check the code matches, and click **Allow**.
3. Pick **Wan 2.2 (Local)** as the video model.

No browser on that machine? Open the printed link on any device. `loar gpu check`
lists missing model files, and `loar gpu connect` switches accounts.

Use `--comfy-url` if ComfyUI is not on `http://127.0.0.1:8188`. Clips also stay
in ComfyUI's `output/loar` folder; delete them there if you don't want copies.

## Images and voice

**Images.** Pick **FLUX.2 klein (My GPU)** or **Z-Image Turbo (My GPU)** as the
image model. Both are free, run only when you pick them, and never fall back to
a paid cloud model if your GPU fails. LOAR GPU downloads their files; with
plain ComfyUI, `loar gpu check` lists what's missing.

**Voice.** ComfyUI has no text-to-speech, so voice engines install separately,
each into its own Python under `~/.loar/voice` (set `LOAR_VOICE_DIR` to move
it). You need [uv](https://docs.astral.sh/uv/) (or `LOAR_UV` pointing at one).

| Engine     | Install                             | Disk  | Card  | What it does                                  |
| ---------- | ----------------------------------- | ----- | ----- | --------------------------------------------- |
| Kokoro     | `loar gpu voice install kokoro`     | ~8 GB | 2 GB+ | 11 preset US/UK voices, fast                  |
| Chatterbox | `loar gpu voice install chatterbox` | ~9 GB | 6 GB+ | Copies a voice from a 10–30s clip; watermarks |

Then restart `loar gpu start`, open the Voice tab, and pick the engine.
`loar gpu voice status` shows what's installed. Install downloads the weights
and says a test line; after that, jobs run offline. Chatterbox asks you to
confirm you have the right to use a voice sample.

Voice only ever runs on your own GPU, never on a shared one: a voice sample is
too personal to send to a stranger's machine.

**3D storyboards.** Boards made at `/storyboard` can render on your own NVIDIA
card. Blender installs into its own Python under `~/.loar/blender` (set
`LOAR_BLENDER_DIR` to move it), about 1.2 GB. You need
[uv](https://docs.astral.sh/uv/).

1. `loar gpu blender install` downloads Blender and renders a test panel on the
   card. If that fails, storyboards stay off for this machine.
2. Restart `loar gpu start`. New boards then go to your GPU by themselves.

LOAR's own render server takes over if your GPU is offline, fails, or hasn't
started a board within 5 minutes. A board goes to another member's GPU only if its
creator picks that ([shared-gpu.md](shared-gpu.md)). Your machine gets the
scene as data, and uploads images only; the `.blend` is made on LOAR's server.

Not yet run on a real card. Not on Macs, and not in the LOAR GPU desktop app's
setup yet: use the CLI. ComfyUI is not needed for storyboards alone: without it,
`loar gpu start` takes storyboards only.

## Game characters

Hear how your characters would do in a game that runs its AI on the player's own
computer. LOAR sends the same line to its hosted model and to a small one on your
card (Qwen 3.5 4B in llama.cpp, the versions LLM for Unity 3.0.3 uses), and shows
both answers.

1. In LOAR GPU, press **Add game characters**. With the CLI, run
   `loar gpu text install`. Either downloads 2.8 GB to `~/.loar/text` (set
   `LOAR_TEXT_DIR` to move it) and asks for a test line. It needs a card with 6 GB
   or more, on 64-bit Windows or Linux.
2. With the CLI, restart `loar gpu start`.
3. Ask an assistant connected to LOAR's MCP server to use `loar_npc_compare` on a
   character from a universe your team runs.

What the character knows is worked out on LOAR's server, with off-limits topics
taken out, before either model sees it. The small model runs only when it
answers, only for you, and never on a shared GPU. It listens on this computer only.

The same model takes over your characters' dialogue in games when your credits
run out: see [universe-api.md](universe-api.md#when-your-credits-run-out).

It stays loaded for 5 minutes after the last line, because loading takes far
longer than answering. It makes room at once for a render, for someone else's work
in ComfyUI, and when LOAR GPU pauses.

Not yet run on a real card.

## From the API or an AI assistant

An API key or LOAR's MCP server can use your GPU too. Connecting, removing and
sharing a GPU still need you to be logged in on the site.

**API.** `GET /trpc/gpu.capabilities` lists your machines and every model, with
`ready`, the `reason` if it isn't, and the `procedure` and key `scope` to use.

```bash
curl https://api.loar.fun/trpc/gpu.capabilities -H "Authorization: Bearer $LOAR_API_KEY"

curl https://api.loar.fun/trpc/image.generate \
  -H "Authorization: Bearer $LOAR_API_KEY" -H 'Content-Type: application/json' \
  -d '{"prompt":"a red fox","routingMode":"manual","selectedModelId":"local-flux2-klein"}'
```

| Makes | Procedure               | Model ids                                  | Scope              |
| ----- | ----------------------- | ------------------------------------------ | ------------------ |
| Image | `image.generate`        | `local-flux2-klein`, `local-z-image-turbo` | `generation.image` |
| Video | `generation.generate`   | `comfy-wan-t2v`, `comfy-wan-i2v`           | `generation.video` |
| Music | `audio.generate`        | `local-ace-step`                           | `generation.audio` |
| Voice | `voice.synthesizeLocal` | `kokoro-82m`, `chatterbox` (as `modelId`)  | `generation.voice` |

Image, music and voice calls stay open until the file is ready. The first one
after a start loads the model and can take minutes, so allow a long timeout.
Video returns a `generationId` at once; check it with `GET /trpc/jobs.status`.
Video also needs `"mode"`: `text_to_video` for `comfy-wan-t2v`, or `image_to_video`
with an `imageUrl` for `comfy-wan-i2v`.

**MCP.** `loar_gpu_status` shows the same list. Assistants pass a model id from it
to `loar_generate_image`, `loar_generate_video` or `loar_generate_music`, and use
`loar_gpu_voice` for speech.

## How it works

```
generate → gpuJobs (Firestore) ← claim ─ loar gpu start → ComfyUI
                                  PUT result → scan, sign, store
                                             → BullMQ → normal completion steps
```

- The agent only makes outbound HTTPS calls. No ports are opened.
- A GPU render never holds a platform worker slot. The BullMQ job is added only
  after the clip is stored.
- A lease lasts 90s and is renewed every 20s. If the machine disappears, the job
  is leased again, up to 3 times. Jobs unfinished after 2 hours are failed.
- Without Redis, the request stays open until the clip arrives.

## Security

- The link shown in the browser can't fetch the token. Only the machine that
  started the request can, once, within 10 minutes of asking.
- Someone could send you their own link. Allowing it would run your clips on
  their machine, so the page names the machine and asks you to compare codes.
- The agent token (`loargpu_…`) is stored hashed, works only on `/api/gpu`, and
  dies when the GPU is removed.
- LOAR sends a workflow name and parameters, never a ComfyUI graph. The graphs
  are fixed in `apps/cli/src/gpu-workflows.ts`.
- LOAR fetches start frames and passes on the bytes, so a job can't point the
  agent at an address on the owner's network.
- Uploads go through the same CSAM gate as user uploads. **In production the gate
  rejects all video until a scanner is configured**, so own-GPU clips will fail
  there without one (see `lib/upload-gate.ts`). It rejects images too, so
  storyboards go straight to LOAR's render server until then, except an admin's own.
