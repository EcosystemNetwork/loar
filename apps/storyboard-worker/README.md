# LOAR storyboard worker

Renders the 3D storyboards behind [loar.fun/storyboard](https://loar.fun/storyboard) with headless Blender.

```
/storyboard ─▶ storyboard3d.create (LOAR server)
                 ├─ LLM writes a scene spec (JSON, never code)
                 ├─ POST /jobs ─▶ this worker ─▶ validate ─▶ queue ─▶ Blender (child process)
                 └─ storyboard3d.get polls GET /jobs/:id, then copies panels + .blend to storage
```

The Blender engine is the [`loar-blender-storyboard`](../../skills/loar-blender-storyboard) skill, unchanged. Agents run the same scripts locally. The worker also serves the skill's `SPEC.md` to the server as the LLM's instructions, so prompt, validator and renderer always match.

If the creator has a GPU online with `loar gpu blender install` done, or picks a [member's GPU](../../docs/shared-gpu.md), that machine renders the panels instead and this worker only makes the `.blend` (`"only": "blend"`, under a second, in its own queue). If the GPU goes away or fails, the board comes here. See [own-gpu.md](../../docs/own-gpu.md).

If the creator picks a frontier image API (Nano Banana Pro or GPT Image 1.5), the LOAR server draws the panels on the creator's own key and this worker again only makes the `.blend`.

## API

Everything except `/health` needs `Authorization: Bearer $STORYBOARD_WORKER_SECRET`.

| Route                            | Does                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------- |
| `GET /health`                    | liveness and queue length                                                                 |
| `GET /guide`                     | the scene spec guide                                                                      |
| `POST /validate` `{spec}`        | 200, or 422 with every problem                                                            |
| `POST /jobs` `{id, spec, only?}` | queue a render, or just the `.blend`; repeating an id is safe; 429 when the queue is full |
| `GET /jobs/:id`                  | `queued`, `running`, `completed` or `failed`, with progress                               |
| `GET /jobs/:id/files/:name`      | `storyboard.png`, `shot_NN.png`, `scene.blend`, `manifest.json`                           |

## Run locally

Needs Python 3.13 (bpy 5.3 has no wheels for other versions).

```bash
pip install -r requirements-dev.txt -r ../../skills/loar-blender-storyboard/scripts/requirements.txt
STORYBOARD_WORKER_SECRET=local-secret-local-secret uvicorn --factory main:create_app --port 8080
pytest    # no Blender needed
```

Then set `STORYBOARD_WORKER_URL=http://localhost:8080` and the same secret on the LOAR server.

## Deploy (Railway)

The build context is the **repo root**, as with `apps/voice-pipeline`.

1. Create an empty service `storyboard-worker` and set `RAILWAY_DOCKERFILE_PATH=apps/storyboard-worker/Dockerfile`, `PORT=8080` and `STORYBOARD_WORKER_SECRET` (`openssl rand -hex 32`).
2. From the repo root: `railway up --service storyboard-worker --ci`. Run it again after changing this folder or the skill; merging does not deploy it.
3. On the `loar` server service, set the same `STORYBOARD_WORKER_SECRET`, and `STORYBOARD_WORKER_URL` to this service's private address with the port, such as `http://storyboard-worker.railway.internal:8080`.

Until step 3 the feature is off: `/storyboard` says so and nothing else changes.

## Render on Modal GPUs (optional)

This service can hand renders to [Modal](https://modal.com), which bills GPUs by the second and runs several boards at once. This service still validates, queues and serves files, and it renders on its own CPU if Modal fails.

1. `pip install modal && modal token new`, then from the repo root `modal deploy apps/storyboard-worker/modal_app.py`.
2. On this service set `STORYBOARD_RENDERER=modal`, `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET`.
3. Deploy the Modal app again whenever `skills/loar-blender-storyboard` changes.

It uses an L4, or an A10 or T4 when none is free (`STORYBOARD_MODAL_GPU=L4,A10,T4`), and at most 4 GPUs at once. Set `STORYBOARD_MODAL_GPU` and `STORYBOARD_MODAL_MAX` when deploying to change that, and set the same `STORYBOARD_MODAL_MAX` here. Also set a spending limit in Modal. A 6-shot board took 23 seconds on an A10.

**Size.** In the default CPU mode there is no GPU. A panel takes roughly 20 to 25 seconds on 2 vCPUs at the default quality, and more cores make it faster. `STORYBOARD_SAMPLES` trades quality for speed.

**One replica.** Jobs live in memory. A restart loses renders in progress, and those boards show "The render was interrupted. Try again."
