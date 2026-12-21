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
  there without one (see `lib/upload-gate.ts`).
