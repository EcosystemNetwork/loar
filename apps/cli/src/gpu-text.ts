/**
 * Small language models on your own GPU, to hear how a LOAR character would do
 * inside a game that runs its AI on the player's computer.
 *
 * Runs llama.cpp's server as a child process for one job at a time, reachable
 * only from this machine, and stops it after so ComfyUI gets the memory back.
 * The llama.cpp build and the model are the ones LLM for Unity 3.0.3 ships, so
 * the answers are what such a game would get.
 *
 * `loar gpu text install` downloads both, checks them against the hashes here,
 * and writes ready.json once a test line came back.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const TEXT_WORKFLOW = 'qwen3.5-4b-q4';

export interface TextFile {
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}

const LLAMA = 'b8209';
const LLAMA_URL = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA}`;
/** Vulkan builds: one small download that runs on any recent graphics card. */
const ENGINES: Record<string, TextFile> = {
  'win32-x64': {
    name: `llama-${LLAMA}-bin-win-vulkan-x64.zip`,
    url: `${LLAMA_URL}/llama-${LLAMA}-bin-win-vulkan-x64.zip`,
    bytes: 48_340_716,
    sha256: '196f50b88349737e4a3e1cd7cd5876be805f33165f4348f1bfd6ffd9194d7d04',
  },
  'linux-x64': {
    name: `llama-${LLAMA}-bin-ubuntu-vulkan-x64.tar.gz`,
    url: `${LLAMA_URL}/llama-${LLAMA}-bin-ubuntu-vulkan-x64.tar.gz`,
    bytes: 42_295_344,
    sha256: '59bc7f7c1e2d45014b8bf3b15026d65d94d67e51c93c041314b7c750c3ecfd6f',
  },
};
const MODEL: TextFile = {
  name: 'Qwen3.5-4B-Q4_K_M.gguf',
  url: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_K_M.gguf',
  bytes: 2_740_937_888,
  sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
};

export const canRunText = (platform = process.platform, arch: string = process.arch) =>
  `${platform}-${arch}` in ENGINES;
/** Everything the install downloads. */
export const TEXT_BYTES = MODEL.bytes + ENGINES['win32-x64'].bytes;

/** Room for a character's canon and the conversation. */
const CONTEXT = 16_384;
const START_TIMEOUT_MS = 3 * 60_000;
const ANSWER_TIMEOUT_MS = 5 * 60_000;

export interface TextRequest {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  maxTokens: number;
  temperature: number;
  /** Hold the model to valid JSON, as a game would with a grammar. */
  json: boolean;
  /** JSON Schema to hold it to instead, as text. */
  schemaJson?: string;
}
export interface TextParams {
  requests: TextRequest[];
}
export interface TextAnswer {
  text: string;
  /** Time to write this answer, without loading the model. */
  ms: number;
  promptTokens: number;
  tokens: number;
}

export const textRoot = () => process.env.LOAR_TEXT_DIR || join(homedir(), '.loar', 'text');
const readyFile = () => join(textRoot(), 'ready.json');
const modelFile = () => join(textRoot(), MODEL.name);

/** The server program, once a finished install of this version is here. */
function readyServer(): string | null {
  try {
    const { engine, model, server } = JSON.parse(readFileSync(readyFile(), 'utf8'));
    if (engine !== LLAMA || model !== MODEL.sha256) return null;
    return existsSync(server) && existsSync(modelFile()) ? server : null;
  } catch {
    return null;
  }
}
export const textReady = () => readyServer() !== null;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

/** Start the server, answer every request in order, stop it. */
export async function answerTexts(
  { requests }: TextParams,
  opts: {
    signal?: AbortSignal;
    onAnswer?: (done: number) => void;
    server?: string;
    model?: string;
  } = {}
): Promise<TextAnswer[]> {
  const server = opts.server ?? readyServer();
  if (!server) throw new Error('The text model is not installed. Run `loar gpu text install`.');
  const port = await freePort();
  // Other programs and web pages on this machine can reach the port, so it needs a key.
  const key = randomBytes(24).toString('hex');
  const gone = new AbortController();
  const signal = AbortSignal.any([gone.signal, ...(opts.signal ? [opts.signal] : [])]);
  signal.throwIfAborted();
  const child = spawn(
    server,
    [
      ...['--model', opts.model ?? modelFile()],
      ...['--host', '127.0.0.1', '--port', String(port)],
      ...['--ctx-size', String(CONTEXT), '--parallel', '1', '--n-gpu-layers', '999'],
      ...['--jinja', '--reasoning-budget', '0', '--no-webui'],
    ],
    {
      // Not an argument: those show in the process list.
      env: { ...process.env, LLAMA_API_KEY: key },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    }
  );
  let tail = '';
  let problem = '';
  child.stderr.on('data', (d: Buffer) => (tail = (tail + d).slice(-4000)));
  const closed = new Promise<void>((resolve) => {
    const end = (why: string) => {
      problem ||= why;
      gone.abort();
      resolve();
    };
    child.on('error', (err) => end(err.message));
    child.on('close', (code) => {
      const last = tail.trim().split('\n').slice(-3).join(' | ');
      end(`it stopped with code ${code}: ${last}`);
    });
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    const giveUpAt = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      signal.throwIfAborted();
      const up = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2_000) }).then(
        (r) => r.ok,
        () => false
      );
      if (up) break;
      if (Date.now() > giveUpAt) throw new Error('it took more than 3 minutes to load');
      await new Promise((r) => setTimeout(r, 250));
    }
    const answers: TextAnswer[] = [];
    for (const r of requests) {
      const started = Date.now();
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)]),
        body: JSON.stringify({
          messages: r.messages,
          max_tokens: r.maxTokens,
          temperature: r.temperature,
          chat_template_kwargs: { enable_thinking: false },
          ...(r.json && {
            response_format: {
              type: 'json_object',
              ...(r.schemaJson && { schema: JSON.parse(r.schemaJson) }),
            },
          }),
        }),
      });
      const body = (await res.json().catch(() => null)) as any;
      if (!res.ok) throw new Error(body?.error?.message ?? `it answered ${res.status}`);
      answers.push({
        text: String(body?.choices?.[0]?.message?.content ?? ''),
        ms: Date.now() - started,
        promptTokens: body?.usage?.prompt_tokens ?? 0,
        tokens: body?.usage?.completion_tokens ?? 0,
      });
      opts.onAnswer?.(answers.length);
    }
    return answers;
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    throw new Error(`Text model failed: ${problem || (err as Error).message}`);
  } finally {
    child.kill();
    // Wait for it to be gone: the next render needs the video memory.
    await Promise.race([closed, new Promise((r) => setTimeout(r, 5_000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

// ── Install ────────────────────────────────────────────────────────────

async function genuine(path: string, f: TextFile, signal?: AbortSignal): Promise<boolean> {
  if ((await stat(path).catch(() => null))?.size !== f.bytes) return false;
  const hash = createHash('sha256');
  await pipeline(createReadStream(path, { highWaterMark: 1 << 20 }), hash, { signal });
  return hash.digest('hex') === f.sha256;
}

type FetchFile = (
  f: TextFile,
  dest: string,
  onBytes: (done: number) => void,
  signal: AbortSignal
) => Promise<void>;

const fetchFile: FetchFile = async (f, dest, onBytes, signal) => {
  const part = `${dest}.part`;
  const res = await fetch(f.url, { signal });
  if (!res.ok || !res.body) throw new Error(`Could not download ${f.name} (${res.status})`);
  let done = 0;
  const body = Readable.fromWeb(res.body as any);
  body.on('data', (c: Buffer) => onBytes((done += c.length)));
  await pipeline(body, createWriteStream(part), { signal });
  if (!(await genuine(part, f, signal))) {
    await rm(part, { force: true });
    throw new Error(`${f.name} arrived damaged. Try again.`);
  }
  await rename(part, dest);
};

/** Windows 10+ ships a tar that also reads zip; Git's, earlier on PATH, does not. */
function unpack(archive: string, into: string, signal: AbortSignal): Promise<void> {
  const tar =
    process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar';
  return new Promise((resolve, reject) => {
    const child = spawn(tar, ['-xf', archive, '-C', into], {
      stdio: 'ignore',
      windowsHide: true,
      signal,
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`Could not unpack ${archive}`))
    );
  });
}

/** Downloads what is missing, then has the model say a line. Safe to run again. */
export async function installText(
  log: (s: string) => void,
  opts: {
    signal?: AbortSignal;
    /** 0 to 1, over the downloads. */
    onProgress?: (fraction: number) => void;
    onTest?: () => void;
    /** The desktop app brings its own, which can resume. */
    fetchFile?: FetchFile;
  } = {}
): Promise<void> {
  const engine = ENGINES[`${process.platform}-${process.arch}`];
  if (!engine) throw new Error('The text model needs 64-bit Windows or Linux.');
  const signal = opts.signal ?? new AbortController().signal;
  const root = textRoot();
  await rm(readyFile(), { force: true });
  await mkdir(root, { recursive: true });

  const total = engine.bytes + MODEL.bytes;
  let before = 0;
  for (const f of [engine, MODEL]) {
    const dest = join(root, f.name);
    if (!(await genuine(dest, f, signal))) {
      log(`Downloading ${f.name} (${(f.bytes / 1e9).toFixed(2)} GB)`);
      const onBytes = (done: number) => opts.onProgress?.((before + done) / total);
      await (opts.fetchFile ?? fetchFile)(f, dest, onBytes, signal);
    }
    before += f.bytes;
    opts.onProgress?.(before / total);
  }

  const dir = join(root, `llama-${LLAMA}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await unpack(join(root, engine.name), dir, signal);
  const program = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const found = (await readdir(dir, { recursive: true })).find(
    (p) => p.split(/[\\/]/).pop() === program
  );
  if (!found) throw new Error(`${program} is missing from ${engine.name}`);
  const server = join(dir, found);

  opts.onTest?.();
  log('Asking the model for a test line');
  const [answer] = await answerTexts(
    {
      requests: [
        {
          messages: [
            { role: 'user', content: 'Greet a traveler in one short sentence, as an innkeeper.' },
          ],
          maxTokens: 60,
          temperature: 0.4,
          json: false,
        },
      ],
    },
    { signal, server }
  );
  if (!answer.text.trim()) throw new Error('The text model answered with nothing.');
  await writeFile(
    readyFile(),
    JSON.stringify({ engine: LLAMA, model: MODEL.sha256, server, at: new Date().toISOString() })
  );
  log(`Ready. It said: ${answer.text.trim()}`);
}
