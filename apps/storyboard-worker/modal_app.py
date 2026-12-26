"""Storyboard renders on Modal: one GPU container per board, billed by the second.

    pip install modal && modal token new
    modal deploy apps/storyboard-worker/modal_app.py

Then set STORYBOARD_RENDERER=modal, MODAL_TOKEN_ID and MODAL_TOKEN_SECRET on the
storyboard worker. The worker validates each spec and calls `render` below;
nothing else does. The engine is the `loar-blender-storyboard` skill, unchanged,
so deploy this again whenever the skill changes.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from collections import deque
from pathlib import Path

import modal

# Modal imports this file again inside the container, where there is no repo.
ROOT = Path(__file__).resolve().parents[2] if modal.is_local() else Path("/")
SKILL = ROOT / "skills/loar-blender-storyboard"
OUTPUTS = ("shot_*.png", "storyboard.png", "scene.blend", "manifest.json")

app = modal.App("loar-storyboard")
image = (
    modal.Image.debian_slim(python_version="3.13")
    # Same libraries as the worker's Dockerfile.
    .apt_install("libegl1", "libgl1", "libgomp1", "libice6", "libsm6", "libx11-6", "libxext6", "libxfixes3",
                 "libxi6", "libxkbcommon0", "libxrender1", "libxxf86vm1", "fonts-dejavu-core")
    .pip_install_from_requirements(str(SKILL / "scripts/requirements.txt"))
    .add_local_dir(str(SKILL), "/skill")
)


def stream(command: list[str], spec: dict, samples: int):
    """Run the engine; yield ("progress", n) per panel, then ("file", name, bytes) for each output."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp)
        (out / "spec.json").write_text(json.dumps(spec))
        env = {k: os.environ[k] for k in ("PATH", "HOME", "LANG", "LD_LIBRARY_PATH") if k in os.environ}
        proc = subprocess.Popen([*command, str(out / "spec.json"), "--out", tmp, "--samples", str(samples)],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", env=env)
        tail: deque[str] = deque(maxlen=25)
        try:
            for line in proc.stdout:
                try:
                    yield "progress", json.loads(line)["progress"]
                except (ValueError, TypeError, KeyError):
                    tail.append(line.rstrip())
            if proc.wait():
                raise RuntimeError(f"Blender exited {proc.returncode}:\n" + "\n".join(tail))
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
        for pattern in OUTPUTS:
            for path in sorted(out.glob(pattern)):
                yield "file", path.name, path.read_bytes()


@app.function(
    image=image,
    # In order of preference. One kind alone can be sold out for many minutes. All
    # of these have ray tracing cores, which Blender uses; A100 and H100 do not.
    gpu=os.environ.get("STORYBOARD_MODAL_GPU", "L4,A10,T4").split(","),
    timeout=900,
    # The spending cap: this many GPUs at most, whatever the queue looks like.
    max_containers=int(os.environ.get("STORYBOARD_MODAL_MAX", "4")),
    scaledown_window=30,
    # It gets everything it needs in the call.
    block_network=True,
)
def render(spec: dict, samples: int):
    yield from stream([sys.executable, "/skill/scripts/storyboard.py", "--device", "gpu"], spec, samples)
