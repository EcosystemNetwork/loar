"""Benchmark shared-GPU models as if the card had less memory. See README.md.

Usage: python bench.py <card_gb> <job> [job...]

Runs each job twice (cold: models load from disk; warm: already loaded) in a
private ComfyUI capped to <card_gb>, using the graphs LOAR ships (graphs.ts
writes them to graphs.json). Appends one line per run to results.jsonl here.
Stops only the ComfyUI it started; touches no other ComfyUI.

Environment:
  COMFY_DIR   ComfyUI checkout with its venv (default ~/ComfyUI)
  MODELS_DIR  extra model folder (default ~/.cache/loar-model-bench/models)
  BENCH_PORT  port for the private ComfyUI (default 8199)
"""
import json, os, platform, random, subprocess, sys, threading, time, urllib.error, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
COMFY = Path(os.environ.get("COMFY_DIR", Path.home() / "ComfyUI"))
MODELS = Path(os.environ.get("MODELS_DIR", Path.home() / ".cache/loar-model-bench/models"))
WORK = MODELS.parent
PORT = int(os.environ.get("BENCH_PORT", "8199"))
URL = f"http://127.0.0.1:{PORT}"
TIMEOUT_S = 900
# A real card also loses about this much to the desktop.
DESKTOP_GB = 0.8


def shipped(name, seed):
    """The graph LOAR ships (apps/cli/src/gpu-models.ts), with a fresh seed."""
    g = json.loads((HERE / "graphs.json").read_text())[name]
    for node in g.values():
        for k in ("seed", "noise_seed"):
            if k in node["inputs"]:
                node["inputs"][k] = seed
    return g


def smi(fields="memory.used,memory.total,temperature.gpu"):
    out = subprocess.check_output(["nvidia-smi", f"--query-gpu={fields}", "--format=csv,noheader,nounits"],
                                  text=True)
    return [x.strip() for x in out.splitlines()[0].split(",")]


def ram_free_gb():
    for line in open("/proc/meminfo"):
        if line.startswith("MemAvailable"):
            return int(line.split()[1]) / 1048576
    return 99.0


def call(path, body=None):
    req = urllib.request.Request(URL + path, json.dumps(body).encode() if body else None,
                                 {"Content-Type": "application/json"})
    try:
        return json.load(urllib.request.urlopen(req, timeout=20))
    except urllib.error.HTTPError as e:
        raise RuntimeError(e.read().decode()[:600])


def machine():
    name, driver = smi("name,driver_version")
    cpu = next((l.split(":", 1)[1].strip() for l in open("/proc/cpuinfo") if l.startswith("model name")), "")
    return {"gpu": name, "driver": driver, "cpu": cpu, "ram_gb": round(os.sysconf("SC_PHYS_PAGES") *
            os.sysconf("SC_PAGE_SIZE") / 1024**3), "os": platform.system()}


def run(name, proc, base):
    peak, low, hot, stop = [0], [99.0], [0], threading.Event()

    def watch():
        while not stop.wait(0.25):
            used, _, temp = (int(x) for x in smi())
            peak[0], hot[0] = max(peak[0], used - base), max(hot[0], temp)
            low[0] = min(low[0], ram_free_gb())
            if low[0] < 0.8:  # protect the desktop
                proc.terminate()

    t = threading.Thread(target=watch, daemon=True)
    t.start()
    t0 = time.time()
    status = "timeout"
    try:
        pid = call("/prompt", {"prompt": shipped(name, random.randrange(2**31))})["prompt_id"]
        while time.time() - t0 < TIMEOUT_S:
            time.sleep(0.25)
            if proc.poll() is not None:
                status = "comfy stopped"
                break
            h = call(f"/history/{pid}").get(pid)
            if h:
                status = h["status"]["status_str"]
                if status != "success":
                    status += " " + next((m[1].get("exception_message", "")[:200]
                                          for m in h["status"]["messages"] if m[0] == "execution_error"), "")
                break
    except Exception as e:
        status = f"error {e}"
    secs = time.time() - t0
    stop.set()
    t.join()
    return dict(seconds=round(secs, 1), peak_vram_gb=round(peak[0] / 1024, 1),
                ram_free_min_gb=round(low[0], 1), max_temp=hot[0], status=status)


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    card, jobs = float(sys.argv[1]), sys.argv[2:]
    unknown = set(jobs) - set(json.loads((HERE / "graphs.json").read_text()))
    if unknown:
        sys.exit(f"Unknown jobs {sorted(unknown)}; run graphs.ts first")
    base = int(smi()[0])
    info = machine()
    (WORK / "paths.yaml").write_text(
        f"bench:\n  base_path: {MODELS}\n  diffusion_models: diffusion_models\n  loras: loras\n"
        "  text_encoders: text_encoders\n  vae: vae\n  upscale_models: upscale_models\n")
    out = WORK / f"out-{card:g}gb"
    for d in ("out", "temp", "user", "input"):
        (out / d).mkdir(parents=True, exist_ok=True)
    log = open(out / "comfy.log", "w")
    proc = subprocess.Popen(
        [str(COMFY / "venv/bin/python"), str(HERE / "cap.py"), "--listen", "127.0.0.1", "--port", str(PORT),
         "--reserve-vram", "0.3", "--disable-dynamic-vram", "--disable-all-custom-nodes", "--disable-api-nodes",
         "--extra-model-paths-config", str(WORK / "paths.yaml"), "--output-directory", str(out / "out"),
         "--temp-directory", str(out / "temp"), "--user-directory", str(out / "user"),
         "--input-directory", str(out / "input"), "--database-url", "sqlite:///:memory:"],
        cwd=COMFY, stdout=log, stderr=log, env={**os.environ, "CAP_GB": f"{card - DESKTOP_GB:.1f}"})
    try:
        for _ in range(240):
            try:
                call("/system_stats")
                break
            except Exception:
                if proc.poll() is not None:
                    sys.exit(f"ComfyUI did not start, see {out}/comfy.log")
                time.sleep(0.5)
        for name in jobs:
            for phase in ("cold", "warm"):
                r = dict(card=card, job=name, phase=phase, **run(name, proc, base), **info,
                         date=time.strftime("%Y-%m-%d"))
                print(json.dumps(r), flush=True)
                with open(HERE / "results.jsonl", "a") as f:
                    f.write(json.dumps(r) + "\n")
                if r["status"] != "success":
                    break
            if proc.poll() is not None:
                break
    finally:
        proc.terminate()
        try:
            proc.wait(20)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    main()
