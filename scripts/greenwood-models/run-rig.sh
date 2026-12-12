#!/usr/bin/env bash
# Rig the 101 Greenwood base bodies (smallclothes) and attach the rigs in the wiki.
#   TRIPO_API_KEY=tsk_... scripts/greenwood-models/run-rig.sh
# Resumable: re-run after any failure; finished bodies are skipped.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 scripts/greenwood-models/rig.py --dir characters --all
pnpm tsx scripts/greenwood-models/publish-to-wiki.ts --rigged --live --commit
