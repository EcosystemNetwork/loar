# Shared-GPU model benchmarks

How fast each model LOAR offers on shared GPUs runs, and how much card memory it
needs. These numbers decide `minVramGb` and `tested` in
[`apps/cli/src/gpu-models.ts`](../../apps/cli/src/gpu-models.ts), which in turn
decide what each host's card is offered.

## How a smaller card is imitated

One real card is capped to look like a smaller one: [`cap.py`](cap.py) starts
ComfyUI so it plans for `card − 0.8 GB` (a real card loses about 0.8 GB to the
desktop) and PyTorch refuses to allocate more. ComfyUI's dynamic VRAM is off, so
results are on the cautious side.

This shows which models **fit** a card size. It does not show how fast a real
smaller card is: a desktop RTX 3080 10 GB has more power than a laptop 3080 Ti,
and a 3060 has less. Treat times as "this GPU, with that much memory".

Each job runs twice: **cold** loads the models from disk, **warm** has them
loaded already. Hosts keep models loaded between jobs, so warm is what creators
usually wait. The jobs use the exact graphs LOAR sends hosts. A job that takes
over 15 minutes counts as timed out.

## Results

Cells: **warm time** (cold time) · peak card memory. Rebuilt by `report.py`;
don't edit by hand.

<!-- results:start -->

### NVIDIA GeForce RTX 3080 Ti Laptop GPU

12th Gen Intel(R) Core(TM) i7-12800H, 31 GB RAM, driver 550.163.01

| Job                            | 8 GB card                | 12 GB card              |
| ------------------------------ | ------------------------ | ----------------------- |
| FLUX.2 klein, 1024² image      | **13s** (108s) · 7.1 GB  | **12s** (36s) · 9.8 GB  |
| Z-Image Turbo, 1024² image     | **35s** (63s) · 5.9 GB   | **35s** (58s) · 11.3 GB |
| FLUX.2 klein 512² + 4x upscale | **12s** (29s) · 6.4 GB   | **9s** (35s) · 10.8 GB  |
| ACE-Step 1.5, 60 s song        | **33s** (288s) · 7.0 GB  | –                       |
| Wan 2.1 small, 5 s 480p clip   | timed out (900s)         | –                       |
| Wan 2.2 fast, 5 s 480p clip    | **106s** (164s) · 7.2 GB | –                       |

<!-- results:end -->

## Run it

Needs an NVIDIA GPU, a ComfyUI checkout with its venv (`COMFY_DIR`, default
`~/ComfyUI`), and the model files. The Wan 2.2 5B files can sit in ComfyUI's
own `models/` folder; the rest go in `MODELS_DIR` (default
`~/.cache/loar-model-bench/models`) under the folder names `gpu-models.ts`
gives, with the SHA-256s it lists.

```sh
cd apps/cli && npx tsx ../../scripts/gpu-bench/graphs.ts && cd -   # graphs LOAR ships
~/ComfyUI/venv/bin/python scripts/gpu-bench/bench.py 8 klein zimage upscale ace wan13 wan5
~/ComfyUI/venv/bin/python scripts/gpu-bench/bench.py 16 wan5hd
python3 scripts/gpu-bench/report.py                                  # update this README
```

Jobs are listed in [`graphs.ts`](graphs.ts). The run uses its own ComfyUI on
port 8199 (`BENCH_PORT`) and stops only that. It stops a job early if free
system memory falls under 0.8 GB, so the desktop stays usable. Expect the card
to run hot (about 80 °C on a laptop) for the length of the run.

Add a result: run the jobs, then `report.py`, and commit `results.jsonl` with
the README. Runs on another machine get their own table.

## Not benchmarked yet

Too big for the test machine's disk, and they need a 24 GB card: Wan 2.2 14B,
Qwen-Image, HiDream, Chroma.
