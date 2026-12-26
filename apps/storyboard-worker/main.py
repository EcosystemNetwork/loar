"""LOAR storyboard worker: renders 3D storyboards for the LOAR server.

The Blender engine is the `loar-blender-storyboard` skill, used unchanged. Jobs
are JSON specs (never code), validated before they are queued, and rendered one
at a time in a child process so a crash or timeout cannot take the API down.

With STORYBOARD_RENDERER=modal, boards render on Modal GPUs instead (modal_app.py),
several at once. If Modal cannot take one, it renders here.

Only the LOAR server talks to this service, with a shared bearer secret. It
keeps no lasting state: the server copies finished files to storage, and
anything left here is deleted after RESULT_TTL_SECONDS.
"""
from __future__ import annotations

import asyncio
import contextlib
import hmac
import json
import os
import re
import shutil
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse

SKILL = Path(os.environ.get("STORYBOARD_SKILL_DIR") or Path(__file__).resolve().parents[2] / "skills/loar-blender-storyboard")
sys.path.insert(0, str(SKILL / "scripts"))
from spec import SpecError, normalize  # noqa: E402

JOB_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
FILE = re.compile(r"^(shot_\d{2}\.png|storyboard\.png|scene\.blend|manifest\.json)$")
MAX_BODY = 256 * 1024


@dataclass
class Job:
    id: str
    spec: dict
    dir: Path
    blend_only: bool = False  # a creator's own GPU makes the panels; we only make the file
    status: str = "queued"  # queued | running | completed | failed
    done: int = 0
    error: str | None = None
    manifest: dict | None = None
    touched: float = field(default_factory=time.time)


async def modal_render(spec, samples):
    import modal  # only needed, and only authenticated, in this mode

    render = modal.Function.from_name("loar-storyboard", "render")
    async for event in render.remote_gen.aio(spec, samples):
        yield event


class Renderer:
    def __init__(self, env=os.environ):
        self.secret = env.get("STORYBOARD_WORKER_SECRET", "")
        if len(self.secret) < 16:
            raise RuntimeError("STORYBOARD_WORKER_SECRET must be set (16+ characters)")
        self.samples = int(env.get("STORYBOARD_SAMPLES", "16"))
        self.timeout = int(env.get("STORYBOARD_TIMEOUT_SECONDS", "900"))
        self.max_queue = int(env.get("STORYBOARD_MAX_QUEUE", "20"))
        self.ttl = int(env.get("RESULT_TTL_SECONDS", "7200"))
        mode = env.get("STORYBOARD_RENDERER") or "cpu"
        if mode not in ("cpu", "modal"):
            raise RuntimeError("STORYBOARD_RENDERER must be cpu or modal")
        if mode == "modal" and not (env.get("MODAL_TOKEN_ID") and env.get("MODAL_TOKEN_SECRET")):
            raise RuntimeError("STORYBOARD_RENDERER=modal needs MODAL_TOKEN_ID and MODAL_TOKEN_SECRET")
        self.remote = modal_render if mode == "modal" else None
        self.remote_samples = int(env.get("STORYBOARD_GPU_SAMPLES", "64"))
        self.parallel = max(1, int(env.get("STORYBOARD_MODAL_MAX", "4"))) if self.remote else 1
        # Whatever happens to Modal, this machine renders one board at a time.
        self.cpu = asyncio.Lock()
        self.command = [sys.executable, str(SKILL / "scripts/storyboard.py")]
        self.root = Path(tempfile.mkdtemp(prefix="storyboard-"))
        self.jobs: dict[str, Job] = {}
        self.queue: asyncio.Queue[Job] = asyncio.Queue()
        # Seconds each, so they do not wait behind full renders.
        self.quick: asyncio.Queue[Job] = asyncio.Queue()

    def pending(self, blend_only=False):
        return [j for j in self.jobs.values() if j.blend_only == blend_only and j.status in ("queued", "running")]

    def submit(self, job_id, spec, blend_only=False):
        if job_id in self.jobs:  # a retried request, not a new render
            return self.jobs[job_id]
        if len(self.pending(blend_only)) >= self.max_queue:
            raise HTTPException(429, "The render queue is full. Try again in a few minutes.")
        job = Job(job_id, spec, self.root / job_id, blend_only)
        self.jobs[job_id] = job
        (self.quick if blend_only else self.queue).put_nowait(job)
        return job

    def view(self, job):
        ahead = [j.id for j in self.pending(job.blend_only)].index(job.id) if job.status == "queued" else 0
        return {"id": job.id, "status": job.status, "done": job.done, "total": len(job.spec["shots"]),
                "ahead": ahead, "error": job.error, "manifest": job.manifest}

    async def run(self, queue):
        while True:
            job = await queue.get()
            try:
                await self.render(job)
            except Exception as e:  # noqa: BLE001 - one bad job must not stop the queue
                print(f"[storyboard] job {job.id} crashed: {e!r}", flush=True)
                job.status, job.error = "failed", "The render failed. Try again."
            job.touched = time.time()

    async def render(self, job):
        job.status = "running"
        job.dir.mkdir(parents=True)
        if job.blend_only:
            return await self.render_here(job)
        if self.remote:
            try:
                return await asyncio.wait_for(self.render_remote(job), self.timeout)
            except asyncio.TimeoutError:
                job.status, job.error = "failed", "The render took too long. Try fewer shots or props."
                return
            except Exception as e:  # noqa: BLE001 - down, out of credit, not deployed: all the same here
                print(f"[storyboard] job {job.id}: Modal failed, rendering here: {e!r}", flush=True)
                job.done = 0
        async with self.cpu:
            await self.render_here(job)

    async def render_remote(self, job):
        async for kind, *rest in self.remote(job.spec, self.remote_samples):
            if kind == "progress":
                job.done = rest[0]
            elif FILE.match(rest[0]):
                (job.dir / rest[0]).write_bytes(rest[1])
        job.manifest, job.status = json.loads((job.dir / "manifest.json").read_text()), "completed"

    async def render_here(self, job):
        spec_file = job.dir / "spec.json"
        spec_file.write_text(json.dumps(job.spec))
        # The child gets no secrets: it only needs to find Python and a home directory.
        env = {k: os.environ[k] for k in ("PATH", "HOME", "LANG", "LD_LIBRARY_PATH") if k in os.environ}
        proc = await asyncio.create_subprocess_exec(
            *self.command, str(spec_file), "--out", str(job.dir), "--samples", str(self.samples),
            *(("--only", "blend") if job.blend_only else ()),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, env=env, cwd=self.root)
        tail: list[str] = []

        async def follow():
            async for raw in proc.stdout:
                line = raw.decode(errors="replace").strip()
                with contextlib.suppress(ValueError, TypeError, KeyError):
                    job.done = json.loads(line)["progress"]
                    continue
                tail[:] = (tail + [line])[-25:]
            await proc.wait()

        try:
            await asyncio.wait_for(follow(), self.timeout)
        except asyncio.TimeoutError:
            job.status, job.error = "failed", "The render took too long. Try fewer shots or props."
            return
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        manifest = job.dir / "manifest.json"
        if proc.returncode or not manifest.exists():
            print(f"[storyboard] job {job.id} exited {proc.returncode}:\n" + "\n".join(tail), flush=True)
            job.status, job.error = "failed", "The render failed. Try again."
            return
        job.manifest, job.status = json.loads(manifest.read_text()), "completed"

    async def sweep(self):
        while True:
            await asyncio.sleep(300)
            self.expire()

    def expire(self):
        for j in list(self.jobs.values()):
            if j.status in ("completed", "failed") and time.time() - j.touched > self.ttl:
                shutil.rmtree(j.dir, ignore_errors=True)
                del self.jobs[j.id]


def create_app(renderer: Renderer | None = None) -> FastAPI:
    r = renderer or Renderer()

    @contextlib.asynccontextmanager
    async def lifespan(_):
        tasks = [*(asyncio.create_task(r.run(r.queue)) for _ in range(r.parallel)),
                 asyncio.create_task(r.run(r.quick)), asyncio.create_task(r.sweep())]
        yield
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        shutil.rmtree(r.root, ignore_errors=True)

    app = FastAPI(title="LOAR storyboard worker", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    def auth(request: Request):
        given = request.headers.get("authorization", "")
        if not hmac.compare_digest(given.encode(), f"Bearer {r.secret}".encode()):
            raise HTTPException(401, "Unauthorized")

    async def read_spec(request: Request):
        size, chunks = 0, []
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_BODY:
                raise HTTPException(413, "Spec is too large")
            chunks.append(chunk)
        try:
            body = json.loads(b"".join(chunks))
        except ValueError:
            raise HTTPException(400, "Body must be JSON") from None
        if not isinstance(body, dict):
            raise HTTPException(400, "Body must be a JSON object")
        try:
            normalize(body.get("spec"))
        except SpecError as e:
            raise HTTPException(422, e.problems[:40]) from None
        return body

    def find(job_id: str) -> Job:
        job = r.jobs.get(job_id)
        if not job:
            raise HTTPException(404, "No such job")
        return job

    @app.get("/health")
    async def health():
        return {"ok": True, "pending": len(r.pending())}

    @app.get("/guide", dependencies=[Depends(auth)])
    async def guide():
        return {"guide": (SKILL / "SPEC.md").read_text(encoding="utf-8")}

    @app.post("/validate", dependencies=[Depends(auth)])
    async def validate(request: Request):
        await read_spec(request)
        return {"ok": True}

    @app.post("/jobs", dependencies=[Depends(auth)])
    async def submit(request: Request):
        body = await read_spec(request)
        if not isinstance(body.get("id"), str) or not JOB_ID.match(body["id"]):
            raise HTTPException(400, "id must be 8-64 characters of A-Z, a-z, 0-9, _ or -")
        if body.get("only") not in (None, "blend"):
            raise HTTPException(400, "only must be blend, or left out")
        return JSONResponse(r.view(r.submit(body["id"], body["spec"], body.get("only") == "blend")), 202)

    @app.get("/jobs/{job_id}", dependencies=[Depends(auth)])
    async def status(job_id: str):
        return r.view(find(job_id))

    @app.get("/jobs/{job_id}/files/{name}", dependencies=[Depends(auth)])
    async def file(job_id: str, name: str):
        job = find(job_id)
        path = job.dir / name
        if not FILE.match(name) or job.status != "completed" or not path.is_file():
            raise HTTPException(404, "No such file")
        return FileResponse(path)

    return app
