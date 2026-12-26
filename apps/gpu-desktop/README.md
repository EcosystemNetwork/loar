# LOAR GPU

Desktop app that renders LOAR clips on your own graphics card. It installs its
own ComfyUI, tests the card, and works while you're away. The agent itself lives
in `apps/cli/src/gpu.ts`; see [own-gpu.md](../../docs/own-gpu.md) and
[shared-gpu.md](../../docs/shared-gpu.md).

| Computer | Needs                                      | Status                          |
| -------- | ------------------------------------------ | ------------------------------- |
| Windows  | NVIDIA, 16 GB video memory                 | Not yet built or run on Windows |
| Linux    | NVIDIA, 16 GB video memory                 | Main development platform       |
| Mac      | M-series, 24 GB memory (Mac mini included) | Experimental, not yet run       |

RTX 50 cards need driver 580 or newer; others need 525. Setup uses about 28 GB.

## Develop

This folder is deliberately outside the pnpm workspace. **Don't run `npm install`
here**: npm treats the repo root as the project and replaces its `node_modules`.

```sh
pnpm install --ignore-workspace
pnpm start            # LOAR_SERVER_URL=http://localhost:… to use a local server
pnpm test
```

Without a window (servers, testing):

```sh
pnpm run build
node dist/headless.cjs check|setup|storyboards|test|run [--data DIR] [--models COMFY_MODELS_DIR]
```

## Release

1. Raise `version` in `package.json` and commit.
2. Push the tag `gpu-desktop-vX.Y.Z`, with the same version.

That publishes the Windows installer and updates the `gpu-desktop-latest` release,
which installed apps check at startup and every 4 hours. They download the new
version in the background, then install it between clips once the computer has
been idle for 5 minutes, or when the user presses **Restart and update**. Models,
settings and the LOAR connection are kept. If the new version needs a newer engine
or another model, it sets that up by itself. Versions before 0.1.2 can't update
themselves: run the new installer over the top once.

To build all three installers without publishing, run the **GPU desktop app**
workflow by hand. Installers are unsigned, so Windows warns and macOS blocks them. Before giving the app to users, add a Windows
code-signing certificate, and an Apple Developer ID with notarization.

## How it behaves

- Downloads are pinned: models and `uv` by SHA-256, ComfyUI by commit, PyTorch by
  version. ComfyUI's other Python packages follow its `requirements.txt`.
- **Add 3D storyboards** installs Blender (NVIDIA only, about 1.2 GB) into
  `~/.loar/blender`, shared with `loar gpu blender install`, and renders a test
  panel. The GPU offers storyboards only after that works.
- ComfyUI listens on localhost only, with custom and API nodes off.
- It pauses when you use the computer (on by default), when another program loads
  the graphics card, on battery, or when you ask. It can't notice a gamepad-only
  game that starts while a clip is already rendering. Pausing returns the clip to LOAR and closes ComfyUI to free video memory.
- On a Mac, ComfyUI runs the text encoder on the CPU, because Metal can't load
  the 8-bit file.
- Earnings are estimates from the test clip at the trial prices in
  `src/earnings.ts`.
