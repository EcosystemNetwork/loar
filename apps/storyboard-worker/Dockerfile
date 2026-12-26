# syntax=docker/dockerfile:1.6
#
# LOAR storyboard worker: headless Blender (the bpy module) behind a small API.
#
# Build from the monorepo root: `docker build -f apps/storyboard-worker/Dockerfile .`
# (same convention as apps/voice-pipeline and apps/mcp-gateway).

# bpy 5.3 ships wheels for Python 3.13 on x86-64 only.
FROM --platform=linux/amd64 python:3.13-slim

ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1

# Libraries bpy links against, plus the font used on the contact sheet.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libegl1 libgl1 libgomp1 libice6 libsm6 libx11-6 libxext6 libxfixes3 libxi6 \
        libxkbcommon0 libxrender1 libxxf86vm1 fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY skills/loar-blender-storyboard/scripts/requirements.txt ./engine-requirements.txt
COPY apps/storyboard-worker/requirements.txt ./
RUN pip install -r engine-requirements.txt -r requirements.txt

COPY skills/loar-blender-storyboard ./skill
COPY apps/storyboard-worker/main.py ./
ENV STORYBOARD_SKILL_DIR=/app/skill

RUN useradd --system --uid 10001 --create-home appuser
USER appuser

# Fail the build, not the first render, if a system library is missing or the app cannot load.
RUN python -c "import bpy, main; print('Blender', bpy.app.version_string)"

# Railway injects PORT. One process: jobs and the queue live in memory.
# An empty host listens on IPv4 and IPv6; Railway's private network can be IPv6 only.
CMD ["sh", "-c", "exec uvicorn --factory main:create_app --host '' --port ${PORT:-8080}"]
