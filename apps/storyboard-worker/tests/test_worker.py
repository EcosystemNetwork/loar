import asyncio
import json
import sys
import time

import pytest
from fastapi.testclient import TestClient

from main import Renderer, create_app

SECRET = "test-secret-test-secret"
AUTH = {"Authorization": f"Bearer {SECRET}"}
SPEC = {"title": "T", "characters": [{"id": "a"}], "shots": [{"framing": "wide"}, {"framing": "close_up", "subjects": ["a"]}]}

FAKE = """
import json, os, sys, pathlib, time
out = pathlib.Path(sys.argv[3]); mode = {mode!r}
assert "STORYBOARD_WORKER_SECRET" not in os.environ
print("noise from blender", flush=True)
if mode == "crash": sys.exit(3)
if mode == "hang": time.sleep(60)
if mode == "slow" and "blend" not in sys.argv: time.sleep(4)
for i in (1, 2):
    (out / f"shot_{{i:02d}}.png").write_bytes(b"png"); print(json.dumps({{"progress": i, "of": 2}}), flush=True)
(out / "storyboard.png").write_bytes(b"sheet"); (out / "scene.blend").write_bytes(b"blend")
(out / "manifest.json").write_text(json.dumps({{"title": "T", "panels": []}}))
"""


def make(tmp_path, mode="ok", **env):
    r = Renderer({"STORYBOARD_WORKER_SECRET": SECRET, **env})
    script = tmp_path / "fake.py"
    script.write_text(FAKE.format(mode=mode))
    r.command = [sys.executable, str(script)]
    return r


def wait(c, job_id):
    for _ in range(200):
        j = c.get(f"/jobs/{job_id}", headers=AUTH).json()
        if j["status"] in ("completed", "failed"):
            return j
        time.sleep(0.05)
    raise AssertionError("job never finished")


def test_refuses_to_start_without_a_secret():
    with pytest.raises(RuntimeError):
        Renderer({})


def test_every_route_but_health_needs_the_secret(tmp_path):
    with TestClient(create_app(make(tmp_path))) as c:
        assert c.get("/health").status_code == 200
        for method, path in (("get", "/guide"), ("post", "/validate"), ("post", "/jobs"), ("get", "/jobs/x"), ("get", "/jobs/x/files/scene.blend")):
            assert getattr(c, method)(path).status_code == 401
            assert getattr(c, method)(path, headers={"Authorization": "Bearer nope"}).status_code == 401


def test_renders_and_serves_only_known_files(tmp_path):
    with TestClient(create_app(make(tmp_path))) as c:
        r = c.post("/jobs", headers=AUTH, json={"id": "job-00001", "spec": SPEC})
        assert r.status_code == 202 and r.json()["total"] == 2
        j = wait(c, "job-00001")
        assert j["status"] == "completed" and j["done"] == 2 and j["manifest"]["title"] == "T"
        assert c.get("/jobs/job-00001/files/shot_02.png", headers=AUTH).content == b"png"
        for bad in ("spec.json", "..%2Fsecret", "shot_09.png"):
            assert c.get(f"/jobs/job-00001/files/{bad}", headers=AUTH).status_code == 404


def test_resubmitting_the_same_id_does_not_render_twice(tmp_path):
    r = make(tmp_path)
    with TestClient(create_app(r)) as c:
        for _ in range(3):
            assert c.post("/jobs", headers=AUTH, json={"id": "job-00001", "spec": SPEC}).status_code == 202
        assert len(r.jobs) == 1


def test_bad_specs_come_back_with_every_problem(tmp_path):
    with TestClient(create_app(make(tmp_path))) as c:
        bad = {"characters": [{"id": "a", "pose": "fly"}], "shots": [{"framing": "pov", "subjects": ["a"]}], "code": "import os"}
        problems = c.post("/validate", headers=AUTH, json={"spec": bad}).json()["detail"]
        assert len(problems) == 3
        assert c.post("/validate", headers=AUTH, json={"spec": None}).status_code == 422
        assert c.post("/validate", headers=AUTH, json=[1]).status_code == 400
        assert c.post("/validate", headers=AUTH, content=b"x" * 300_000).status_code == 413
        assert c.post("/jobs", headers=AUTH, json={"id": "../../etc", "spec": SPEC}).status_code == 400


@pytest.mark.parametrize("mode,env,text", [("crash", {}, "failed"), ("hang", {"STORYBOARD_TIMEOUT_SECONDS": "1"}, "too long")])
def test_failures_are_reported_and_the_queue_keeps_going(tmp_path, mode, env, text):
    r = make(tmp_path, mode, **env)
    with TestClient(create_app(r)) as c:
        c.post("/jobs", headers=AUTH, json={"id": "job-00001", "spec": SPEC})
        j = wait(c, "job-00001")
        assert j["status"] == "failed" and text in j["error"]
        (tmp_path / "fake.py").write_text(FAKE.format(mode="ok"))
        c.post("/jobs", headers=AUTH, json={"id": "job-00002", "spec": SPEC})
        assert wait(c, "job-00002")["status"] == "completed"


def test_full_queue_is_refused_and_old_results_expire(tmp_path):
    r = make(tmp_path, STORYBOARD_MAX_QUEUE="0")
    with TestClient(create_app(r)) as c:
        assert c.post("/jobs", headers=AUTH, json={"id": "job-00001", "spec": SPEC}).status_code == 429
        r.max_queue = 5
        c.post("/jobs", headers=AUTH, json={"id": "job-00001", "spec": SPEC})
        wait(c, "job-00001")
        r.ttl = -1
        r.expire()
        assert c.get("/jobs/job-00001", headers=AUTH).status_code == 404
        assert not (r.root / "job-00001").exists()


def test_blend_only_jobs_skip_the_render_queue(tmp_path):
    r = make(tmp_path, "slow")
    with TestClient(create_app(r)) as c:
        c.post("/jobs", headers=AUTH, json={"id": "job-render1", "spec": SPEC})
        c.post("/jobs", headers=AUTH, json={"id": "job-blend01", "spec": SPEC, "only": "blend"})
        assert wait(c, "job-blend01")["status"] == "completed"
        assert c.get("/jobs/job-render1", headers=AUTH).json()["status"] == "running"
        assert c.get("/jobs/job-blend01/files/scene.blend", headers=AUTH).content == b"blend"
        assert c.post("/jobs", headers=AUTH, json={"id": "job-00009", "spec": SPEC, "only": "rm"}).status_code == 400


def test_guide_is_the_skill_spec_and_fits_the_llm_message_cap(tmp_path):
    with TestClient(create_app(make(tmp_path))) as c:
        guide = c.get("/guide", headers=AUTH).json()["guide"]
    assert guide.startswith("# Scene spec")
    assert len(guide) < 10_000  # the server's sanitizePrompt cuts messages here


def test_docs_list_every_value_the_validator_accepts():
    from main import SKILL
    guide = (SKILL / "SPEC.md").read_text()
    vocab = json.loads((SKILL / "scripts/vocab.json").read_text())
    missing = [v for k, vals in vocab.items() if k != "limits" for v in vals if v not in guide]
    assert not missing


def test_examples_are_valid():
    from main import SKILL, normalize
    for f in (SKILL / "examples").glob("*.json"):
        normalize(json.loads(f.read_text()))


def test_blocking_carries_over_between_shots():
    from main import normalize
    s = normalize({"characters": [{"id": "a", "position": [0, 0]}], "props": [{"id": "c", "type": "chair"}],
                   "shots": [{"blocking": {"a": {"pose": "walk", "move_to": [3, 0]}}}, {}, {"blocking": {"a": {"on": "c"}}}, {}]})
    cast = [x["cast"]["a"] for x in s["shots"]]
    assert cast[1]["position"] == [3, 0, 0] and cast[1]["move_to"] is None
    assert cast[2]["pose"] == "sit" and cast[3]["on"] == "c"


MODAL = {"STORYBOARD_RENDERER": "modal", "MODAL_TOKEN_ID": "ak-x", "MODAL_TOKEN_SECRET": "as-x"}


def test_modal_mode_needs_its_token():
    with pytest.raises(RuntimeError, match="MODAL_TOKEN_ID"):
        Renderer({"STORYBOARD_WORKER_SECRET": SECRET, "STORYBOARD_RENDERER": "modal"})
    with pytest.raises(RuntimeError, match="cpu or modal"):
        Renderer({"STORYBOARD_WORKER_SECRET": SECRET, "STORYBOARD_RENDERER": "mdoal"})


def test_modal_renders_several_boards_at_once_and_keeps_only_known_files(tmp_path):
    r = make(tmp_path, "crash", **MODAL)  # rendering here would fail
    running, most = 0, 0

    async def remote(spec, samples):
        nonlocal running, most
        running += 1
        most = max(most, running)
        assert samples == 64
        yield "progress", 1
        await asyncio.sleep(0.3)
        for name in ("shot_01.png", "storyboard.png", "scene.blend", "../evil.png"):
            yield "file", name, b"gpu"
        yield "file", "manifest.json", b'{"title": "T", "panels": []}'
        running -= 1

    r.remote = remote
    with TestClient(create_app(r)) as c:
        for i in range(3):
            c.post("/jobs", headers=AUTH, json={"id": f"job-0000{i}", "spec": SPEC})
        assert all(wait(c, f"job-0000{i}")["status"] == "completed" for i in range(3))
        assert c.get("/jobs/job-00001/files/shot_01.png", headers=AUTH).content == b"gpu"
    assert most == 3 and not (r.root / "evil.png").exists()


def test_a_board_renders_here_when_modal_fails(tmp_path):
    r = make(tmp_path, **MODAL)

    async def remote(spec, samples):
        yield "progress", 1
        raise ConnectionError("modal is down")

    r.remote = remote
    with TestClient(create_app(r)) as c:
        c.post("/jobs", headers=AUTH, json={"id": "job-00001", "spec": SPEC})
        assert wait(c, "job-00001")["status"] == "completed"
        assert c.get("/jobs/job-00001/files/shot_02.png", headers=AUTH).content == b"png"


def test_modal_time_limit(tmp_path):
    r = make(tmp_path, STORYBOARD_TIMEOUT_SECONDS="1", **MODAL)

    async def remote(spec, samples):
        await asyncio.sleep(30)
        yield "progress", 1

    r.remote = remote
    with TestClient(create_app(r)) as c:
        c.post("/jobs", headers=AUTH, json={"id": "job-00001", "spec": SPEC})
        assert "too long" in wait(c, "job-00001")["error"]


def test_what_modal_runs_streams_progress_then_files(tmp_path):
    from modal_app import stream
    script = tmp_path / "fake.py"
    script.write_text(FAKE.format(mode="ok"))
    events = list(stream([sys.executable, str(script)], SPEC, 8))
    assert events[:2] == [("progress", 1), ("progress", 2)]
    assert {e[1] for e in events[2:]} == {"shot_01.png", "shot_02.png", "storyboard.png", "scene.blend", "manifest.json"}
    script.write_text(FAKE.format(mode="crash"))
    with pytest.raises(RuntimeError, match="noise from blender"):
        list(stream([sys.executable, str(script)], SPEC, 8))
