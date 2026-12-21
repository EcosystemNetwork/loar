"""Rebuild the results tables in README.md from results.jsonl.

Usage: python report.py
One table per test machine. Each cell is the latest run of that job at that
card size: warm seconds (cold seconds in brackets) and peak card memory.
"""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
JOBS = {
    "klein": "FLUX.2 klein, 1024² image",
    "zimage": "Z-Image Turbo, 1024² image",
    "upscale": "FLUX.2 klein 512² + 4x upscale",
    "ace": "ACE-Step 1.5, 60 s song",
    "wan13": "Wan 2.1 small, 5 s 480p clip",
    "wan5": "Wan 2.2 fast, 5 s 480p clip",
    "wan5hd": "Wan 2.2 fast, 5 s 720p clip",
}


def cell(runs):
    warm = next((r for r in runs if r["phase"] == "warm"), None)
    cold = next((r for r in runs if r["phase"] == "cold"), None)
    if cold and cold["status"] != "success":
        why = "timed out" if cold["status"] == "timeout" else "failed"
        return f"{why} ({cold['seconds']:.0f}s)"
    if not warm:
        return "–"
    extra = f" ({cold['seconds']:.0f}s)" if cold else ""
    return f"**{warm['seconds']:.0f}s**{extra} · {warm['peak_vram_gb']} GB"


def tables(rows):
    out = []
    machines = {}
    for r in rows:
        machines.setdefault(r.get("gpu", "NVIDIA GeForce RTX 3080 Ti Laptop GPU"), []).append(r)
    for gpu, runs in machines.items():
        first = runs[-1]
        cards = sorted({r["card"] for r in runs})
        latest = {}
        for r in runs:  # later lines win
            latest.setdefault((r["job"], r["card"]), {})[r["phase"]] = r
        spec = ", ".join(
            x for x in (first.get("cpu"), f"{first['ram_gb']} GB RAM" if first.get("ram_gb") else None,
                        f"driver {first['driver']}" if first.get("driver") else None) if x
        )
        out.append(f"### {gpu}" + (f"\n\n{spec}" if spec else ""))
        out.append("")
        out.append("| Job | " + " | ".join(f"{c:g} GB card" for c in cards) + " |")
        out.append("| --- | " + " | ".join("---" for _ in cards) + " |")
        for job, label in JOBS.items():
            if not any((job, c) in latest for c in cards):
                continue
            cells = [cell(list(latest.get((job, c), {}).values())) for c in cards]
            out.append(f"| {label} | " + " | ".join(cells) + " |")
        out.append("")
    return "\n".join(out).rstrip()


def main():
    rows = [json.loads(l) for l in (HERE / "results.jsonl").read_text().splitlines() if l.strip()]
    readme = HERE / "README.md"
    text = readme.read_text()
    new = re.sub(
        r"(<!-- results:start -->).*?(<!-- results:end -->)",
        lambda m: f"{m.group(1)}\n{tables(rows)}\n{m.group(2)}",
        text,
        flags=re.S,
    )
    readme.write_text(new)
    print(f"{len(rows)} runs written to {readme}")


if __name__ == "__main__":
    main()
