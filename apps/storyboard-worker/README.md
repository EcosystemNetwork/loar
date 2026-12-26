# LOAR storyboard worker

Renders the 3D storyboards behind [loar.fun/storyboard](https://loar.fun/storyboard) with headless Blender.

```
/storyboard ─▶ storyboard3d.create (LOAR server)
                 ├─ LLM writes a scene spec (JSON, never code)
                 ├─ POST /jobs ─▶ this worker ─▶ validate ─▶ queue ─▶ Blender (child process)
                 └─ storyboard3d.get polls GET /jobs/:id, then copies panels + .blend to storage
```

The Blender engine is the [`loar-blender-storyboard`](../../skills/loar-blender-storyboard) skill, unchanged. Agents run the same scripts locally. The worker also serves the skill's `SPEC.md` to the server as the LLM's instructions, so prompt, validator and renderer always match.

If the creator has a GPU online with `loar gpu blender install` done, that machine renders the panels instead and this worker only makes the `.blend` (`"only": "blend"`, under a second, in its own queue). If the GPU goes away or fails, the board comes here. See [own-gpu.md](../../docs/own-gpu.md).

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

1. Create a service `storyboard-worker` from this repo with the config file `apps/storyboard-worker/railway.json`.
2. Set `STORYBOARD_WORKER_SECRET` (`openssl rand -hex 32`).
3. On the `loar` server service, set the same `STORYBOARD_WORKER_SECRET`, and `STORYBOARD_WORKER_URL` to this service's private address.

Until step 3 the feature is off: `/storyboard` says so and nothing else changes.

**Size.** CPU only, no GPU. A panel takes roughly 20 to 25 seconds on 2 vCPUs at the default quality, and more cores make it faster. `STORYBOARD_SAMPLES` trades quality for speed.

**One replica.** Jobs live in memory. A restart loses renders in progress, and those boards show "The render was interrupted. Try again."
