# LOAR GPU

Desktop app that renders LOAR clips on your own graphics card. It installs its
own ComfyUI, tests the card, and works while you're away. The agent itself lives
in `apps/cli/src/gpu.ts`; see [own-gpu.md](../../docs/own-gpu.md) and
[shared-gpu.md](../../docs/shared-gpu.md).

| Computer | Needs                                         | Status                          |
| -------- | --------------------------------------------- | ------------------------------- |
| Windows  | NVIDIA, 16 GB video memory                    | Not yet built or run on Windows |
| Linux    | NVIDIA, 16 GB video memory                    | Main development platform       |
| Mac      | M-series, 24 GB memory (Mac mini included)    | Experimental, not yet run       |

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
node dist/headless.cjs check|setup|test|run [--data DIR] [--models COMFY_MODELS_DIR]
```

## Release

Run the **GPU desktop app** workflow in GitHub Actions. It builds all three
installers as artifacts and publishes nothing. They are unsigned, so Windows
warns and macOS blocks them. Before giving the app to users, add a Windows
code-signing certificate, and an Apple Developer ID with notarization.

## How it behaves

- Downloads are pinned: models and `uv` by SHA-256, ComfyUI by commit, PyTorch by
  version. ComfyUI's other Python packages follow its `requirements.txt`.
- ComfyUI listens on localhost only, with custom and API nodes off.
- It pauses when you use the computer (on by default), when another program loads
  the graphics card, on battery, or when you ask. It can't notice a gamepad-only
  game that starts while a clip is already rendering. Pausing returns the clip to LOAR and closes ComfyUI to free video memory.
- On a Mac, ComfyUI runs the text encoder on the CPU, because Metal can't load
  the 8-bit file.
- Earnings are estimates from the test clip at the trial prices in
  `src/earnings.ts`.
