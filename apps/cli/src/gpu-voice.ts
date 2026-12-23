/**
 * Voice on your own GPU: Kokoro (preset voices) and Chatterbox (clones a voice
 * from a short sample). ComfyUI has no text-to-speech, so each engine lives in
 * its own Python environment under ~/.loar/voice/<engine>, made by uv, and runs
 * one job at a time as a child process. Nothing here touches ComfyUI's Python:
 * Chatterbox pins torch 2.6, which would break it.
 *
 * `loar gpu voice install <engine>` makes the environment, downloads the
 * weights with a test line, and writes ready.json. The agent offers an engine
 * only once that file exists, and runs it offline after that.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type VoiceEngine = 'kokoro' | 'chatterbox';
export const VOICE_ENGINES: VoiceEngine[] = ['kokoro', 'chatterbox'];

interface EngineSpec {
  python: string;
  packages: string[];
  /** Rough disk use once installed, for the install message. */
  diskGb: number;
}

const ENGINES: Record<VoiceEngine, EngineSpec> = {
  kokoro: {
    python: '3.12',
    packages: [
      'kokoro==0.9.4',
      'soundfile==0.14.0',
      'torch',
      // misaki downloads this on first use with pip, which a uv venv lacks.
      'en_core_web_sm @ https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl',
    ],
    diskGb: 8,
  },
  chatterbox: {
    python: '3.11',
    packages: [
      'chatterbox-tts==0.1.7',
      'soundfile==0.14.0',
      // Its watermarker (resemble-perth) imports pkg_resources; uv venvs ship without it.
      'setuptools==80.9.0',
    ],
    diskGb: 9,
  },
};

/** Kokoro's voices LOAR offers. The first letter picks the accent: a = US, b = UK. */
export const KOKORO_VOICES = [
  'af_heart',
  'af_bella',
  'af_nicole',
  'af_sarah',
  'am_adam',
  'am_michael',
  'am_fenrir',
  'bf_emma',
  'bf_isabella',
  'bm_george',
  'bm_lewis',
] as const;

export const voiceRoot = () => process.env.LOAR_VOICE_DIR || join(homedir(), '.loar', 'voice');
const engineDir = (e: VoiceEngine) => join(voiceRoot(), e);
const venvPython = (e: VoiceEngine) =>
  process.platform === 'win32'
    ? join(engineDir(e), 'venv', 'Scripts', 'python.exe')
    : join(engineDir(e), 'venv', 'bin', 'python');
const readyFile = (e: VoiceEngine) => join(engineDir(e), 'ready.json');

/** True once `loar gpu voice install` finished for this engine. */
export const voiceReady = (e: VoiceEngine) => existsSync(readyFile(e)) && existsSync(venvPython(e));

export interface VoiceParams {
  text: string;
  /** Kokoro preset id; ignored by Chatterbox. */
  voice: string;
  /** 0.5 to 2. Kokoro only. */
  speed: number;
  /** 0.25 to 2: how emotional Chatterbox sounds. */
  exaggeration: number;
  seed: number;
}

const SCRIPT = String.raw`
import json, os, re, sys
import numpy as np
import soundfile as sf
import torch

engine, out = sys.argv[1], sys.argv[2]
p = json.load(sys.stdin)
torch.manual_seed(int(p.get("seed", 0)))
device = "cuda" if torch.cuda.is_available() else "cpu"

def chunks(text, limit=280):
    parts, cur = [], ""
    for s in re.split(r"(?<=[.!?])\s+", text.strip()):
        if cur and len(cur) + len(s) + 1 > limit:
            parts.append(cur); cur = s
        else:
            cur = (cur + " " + s).strip()
    if cur: parts.append(cur)
    return parts

if p.get("prefetch"):
    # Install time: fetch every voice now, since jobs run offline.
    from huggingface_hub import hf_hub_download
    for v in p["prefetch"]:
        hf_hub_download("hexgrad/Kokoro-82M", f"voices/{v}.pt")

if engine == "kokoro":
    from kokoro import KPipeline
    voice = p["voice"]
    pipe = KPipeline(lang_code=voice[0], repo_id="hexgrad/Kokoro-82M", device=device)
    audio = [a.numpy() if hasattr(a, "numpy") else a
             for _, _, a in pipe(p["text"], voice=voice, speed=float(p.get("speed", 1)))]
    sr = 24000
else:
    from chatterbox.tts import ChatterboxTTS
    model = ChatterboxTTS.from_pretrained(device=device)
    ref = p.get("reference")
    audio = []
    for c in chunks(p["text"]):
        wav = model.generate(c, audio_prompt_path=ref,
                             exaggeration=float(p.get("exaggeration", 0.5)), cfg_weight=0.5)
        audio.append(wav.squeeze(0).cpu().numpy())
    sr = model.sr

if not audio:
    sys.exit("The engine made no audio")
gap = np.zeros(int(sr * 0.15), dtype=np.float32)
joined = np.concatenate([x for a in audio for x in (np.asarray(a, dtype=np.float32), gap)][:-1])
sf.write(out, joined, sr, format="MP3")
print(json.dumps({"seconds": round(len(joined) / sr, 2)}))
`;

/** uv: LOAR_UV (the desktop app's copy), else on PATH. */
function uvPath(): string {
  return process.env.LOAR_UV || 'uv';
}

function run(
  cmd: string,
  args: string[],
  opts: {
    env?: NodeJS.ProcessEnv;
    input?: string;
    signal?: AbortSignal;
    onLine?: (s: string) => void;
  } = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...opts.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      signal: opts.signal,
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d: Buffer) => {
      err = (err + d).slice(-8000);
      if (opts.onLine) for (const l of String(d).split('\n')) if (l.trim()) opts.onLine(l.trim());
    });
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        e.code === 'ENOENT' && cmd === uvPath()
          ? new Error('uv is not installed. Get it from https://docs.astral.sh/uv/ and try again.')
          : e
      )
    );
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      else {
        const last = err.trim().split('\n').slice(-3).join(' | ');
        reject(new Error(`${cmd === uvPath() ? 'uv' : 'Voice engine'} failed: ${last}`));
      }
    });
    child.stdin.end(opts.input ?? '');
  });
}

/** Weights go here, so a job never reaches the network once installed. */
const hfEnv = (e: VoiceEngine, offline: boolean): NodeJS.ProcessEnv => ({
  HF_HOME: join(engineDir(e), 'hf'),
  HF_HUB_DISABLE_TELEMETRY: '1',
  ...(offline && { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' }),
  PYTHONIOENCODING: 'utf-8',
});

export async function installVoice(e: VoiceEngine, log: (s: string) => void): Promise<void> {
  const spec = ENGINES[e];
  const dir = engineDir(e);
  log(`Installing ${e} into ${dir} (about ${spec.diskGb} GB)`);
  await rm(readyFile(e), { force: true });
  await mkdir(dir, { recursive: true });
  // uv's shared cache: torch downloaded once is reused across environments.
  const env = {};
  await run(uvPath(), ['venv', '--allow-existing', '--python', spec.python, join(dir, 'venv')], {
    env,
  });
  log('Downloading Python packages');
  await run(
    uvPath(),
    [
      'pip',
      'install',
      '--python',
      venvPython(e),
      // Picks the CUDA build that matches this machine's driver.
      '--torch-backend',
      'auto',
      ...spec.packages,
    ],
    { env }
  );
  await writeFile(join(dir, 'voice.py'), SCRIPT);
  log('Downloading the voice model and saying a test line');
  const out = join(dir, 'test.mp3');
  await synthesize(
    e,
    { text: 'Hello from LOAR.', voice: 'af_heart', speed: 1, exaggeration: 0.5, seed: 1 },
    out,
    { offline: false, prefetch: e === 'kokoro' ? [...KOKORO_VOICES] : undefined }
  );
  await writeFile(
    readyFile(e),
    JSON.stringify({ engine: e, packages: spec.packages, at: new Date().toISOString() })
  );
  log(`${e} is ready. Test line: ${out}`);
}

/** Write an MP3 of `params` to `out`. `reference` is a short clip for Chatterbox to copy. */
export async function synthesize(
  e: VoiceEngine,
  params: VoiceParams,
  out: string,
  opts: { reference?: string; signal?: AbortSignal; offline?: boolean; prefetch?: string[] } = {}
): Promise<{ seconds: number }> {
  const script = join(engineDir(e), 'voice.py');
  // Rewrite each time so an updated CLI fixes old installs.
  if ((await readFile(script, 'utf8').catch(() => '')) !== SCRIPT) await writeFile(script, SCRIPT);
  const res = await run(venvPython(e), [script, e, out], {
    env: hfEnv(e, opts.offline ?? true),
    input: JSON.stringify({
      ...params,
      reference: opts.reference ?? null,
      prefetch: opts.prefetch ?? null,
    }),
    signal: opts.signal,
  });
  const last = res.trim().split('\n').pop() ?? '{}';
  return JSON.parse(last) as { seconds: number };
}
