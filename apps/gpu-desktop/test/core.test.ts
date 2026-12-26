import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { describeJob } from '../../cli/src/gpu';
import { kindOf, OUTPUT } from '../../cli/src/gpu-models';
import { MODEL_FILES } from '../../cli/src/gpu-workflows';
import { comfyArgs } from '../src/comfy';
import { download } from '../src/download';
import { estimate } from '../src/earnings';
import { moveFile } from '../src/files';
import { GpuGate } from '../src/gpu-gate';
import { cudaEnv, judge, parseSmi, type Machine } from '../src/machine';
import { downloadsFor, MODELS, planFor } from '../src/manifest';
import { ClipProgress, Plan, type Progress } from '../src/progress';
import { modelPathsYaml, paths } from '../src/setup';
import { canInstallNow } from '../src/updates';
import { Worker, type WorkerState } from '../src/worker';

const nvidia = (o: Partial<Machine> = {}): Machine => ({
  platform: 'win32',
  arch: 'x64',
  kind: 'nvidia',
  gpuName: 'RTX',
  memoryGb: 16,
  driver: '550.1',
  computeCap: 8.6,
  index: 0,
  ...o,
});
const mac = (o: Partial<Machine> = {}): Machine => ({
  platform: 'darwin',
  arch: 'arm64',
  kind: 'apple',
  gpuName: 'Apple M4 Pro',
  memoryGb: 48,
  driver: null,
  computeCap: null,
  index: null,
  ...o,
});

test('reads nvidia-smi', () => {
  assert.deepEqual(parseSmi('0, NVIDIA GeForce RTX 3080 Ti Laptop GPU, 16384, 550.163.01, 8.6\n'), {
    gpuName: 'NVIDIA GeForce RTX 3080 Ti Laptop GPU',
    memoryGb: 16,
    driver: '550.163.01',
    computeCap: 8.6,
    index: 0,
  });
  // the bigger card is second in PCI order
  assert.equal(parseSmi('0, A, 8192, 550.1, 8.9\n1, B, 24576, 550.1, 8.6\n')!.index, 1);
  assert.deepEqual(cudaEnv(1), { CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: '1' });
  assert.deepEqual(cudaEnv(null), {});
  assert.equal(parseSmi(''), null);
});

test('downloads only what the card needs', () => {
  const names = (v: Parameters<typeof downloadsFor>[0], skip: any[] = []) =>
    downloadsFor(v, skip).map((m) => m.name);
  const rtx30 = judge(nvidia({ memoryGb: 10 }));
  // One image model: klein on older cards, Z-Image on RTX 50.
  assert.ok(names(rtx30).includes('flux-2-klein-4b.safetensors'));
  assert.ok(!names(rtx30).includes('z_image_turbo_nvfp4.safetensors'));
  const rtx50 = judge(nvidia({ memoryGb: 16, computeCap: 12, driver: '581.2' }));
  assert.ok(names(rtx50).includes('z_image_turbo_nvfp4.safetensors'));
  assert.ok(!names(rtx50).includes('flux-2-klein-4b.safetensors'));
  // Skipping a kind drops its files.
  const noVideo = names(rtx30, ['video']);
  assert.ok(!noVideo.includes('wan2.2_ti2v_5B_fp16.safetensors'));
  assert.ok(noVideo.includes('acestep_v1.5_turbo.safetensors'));
  // Plan sizes add up to the files fetched, shared files counted once.
  const plan = planFor(rtx30, ['music']);
  const planned = plan.filter((i) => i.chosen).reduce((n, i) => n + i.bytes, 0);
  const fetched = downloadsFor(rtx30, ['music']).reduce((n, m) => n + m.bytes, 0);
  assert.equal(planned, fetched);
  assert.deepEqual(
    plan.map((i) => [i.kind, i.chosen]),
    [
      ['image', true],
      ['video', true],
      ['music', false],
    ]
  );
  // Macs get Wan only.
  assert.deepEqual(
    planFor(judge(mac())).map((i) => i.kind),
    ['video']
  );
});

test('judges computers', () => {
  assert.match(judge(nvidia()).torchIndex!, /cu126$/);
  assert.match(judge(nvidia({ computeCap: 12, driver: '581.2' })).torchIndex!, /cu130$/);
  assert.equal(judge(nvidia({ computeCap: 12, driver: '570.1' })).ok, false);
  assert.equal(judge(nvidia({ memoryGb: 6 })).ok, false);
  const small = judge(nvidia({ memoryGb: 10 }));
  assert.equal(small.ok, true);
  assert.equal(small.fullVideo, false);
  // A 10 GB card gets images, music and Wan with the fast LoRA for its own 480p clips.
  const files = downloadsFor(small).map((m) => m.name);
  assert.ok(files.includes('acestep_v1.5_turbo.safetensors'));
  assert.ok(files.includes('wan2.2_ti2v_5B_fp16.safetensors'));
  assert.ok(files.includes('Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors'));
  assert.equal(judge(nvidia()).fullVideo, true);
  assert.ok(
    downloadsFor(judge(nvidia())).some((m) => m.name === 'wan2.2_ti2v_5B_fp16.safetensors')
  );
  assert.equal(judge(nvidia({ kind: 'none' })).ok, false);
  assert.deepEqual([judge(mac()).ok, judge(mac()).torchIndex], [true, null]);
  assert.match(judge(mac()).message!, /experimental/);
  assert.equal(judge(mac({ memoryGb: 16 })).ok, false);
  assert.equal(judge(mac({ kind: 'none', arch: 'x64' })).ok, false);
});

test('pins every model the agent asks for', () => {
  for (const { file } of Object.values(MODEL_FILES)) assert.ok(MODELS.some((m) => m.name === file));
  for (const m of MODELS)
    assert.match(m.url, /^https:\/\/huggingface\.co\/.*\/resolve\/[0-9a-f]{40}\//);
});

test('keeps ComfyUI on localhost and leaves CUDA flags off a Mac', () => {
  const p = paths('/x');
  const args = comfyArgs(p, 5, 'darwin');
  assert.equal(args[args.indexOf('--listen') + 1], '127.0.0.1');
  assert.ok(!args.includes('--fast-disk'));
  assert.ok(comfyArgs(p, 5, 'win32').includes('--fast-disk'));
});

test('stays off a card another program is using', () => {
  const load = (percent: number, usedGb = 1) => ({ watts: 50, percent, usedGb });
  const g = new GpuGate();
  assert.equal(g.update(load(31), 'off', 0), false);
  assert.equal(g.update(load(95), 'waiting', 5_000), false); // one spike
  assert.equal(g.update(load(95), 'waiting', 10_000), true);
  assert.equal(g.update(load(20), 'off', 40_000), true); // a loading screen
  assert.equal(g.update(load(20), 'off', 71_000), false);
  assert.equal(g.update(load(99, 14), 'rendering', 80_000), false); // that is us
  assert.equal(g.update(load(10, 14), 'waiting', 85_000), false); // our models
  g.update(load(10, 6), 'off', 90_000);
  assert.equal(g.update(load(10, 6), 'off', 95_000), true);
  assert.equal(g.update(null, 'off', 200_000), false);
});

test('writes Windows paths safely', () => {
  assert.equal(
    modelPathsYaml(new Map([['vae', new Set(['C:\\a "b"', 'D:\\c'])]])),
    'loar:\n  vae: "C:\\\\a \\"b\\"\\nD:\\\\c"\n'
  );
});

test('one bar covers every stage, never goes back, and learns the real pace', () => {
  let now = 0;
  const seen: Progress[] = [];
  const plan = new Plan(
    [
      { id: 'a', label: 'A', seconds: 100 },
      { id: 'b', label: 'B', seconds: 300 },
    ],
    (x) => seen.push(x),
    () => now
  );
  plan.report('a', 0);
  assert.deepEqual([seen[0].percent, seen[0].secondsLeft, seen[0].of], [0, null, 2]);
  now = 16_000;
  plan.report('a', 0.04); // 1% in 16s is a slow start, not a 26-minute job
  assert.equal(seen.pop()!.secondsLeft, 396);
  now = 200_000; // twice as slow as planned
  plan.report('a', 1);
  assert.deepEqual([seen[1].percent, seen[1].secondsLeft], [25, 600]);
  plan.report('b', 0.5);
  assert.deepEqual([seen[2].percent, seen[2].number], [62, 2]);
  plan.report('b', 0.1);
  assert.equal(seen[3].percent, 62);
  plan.report('b', 1);
  assert.equal(seen[4].percent, 100);
});

test('follows a clip at its real pace', () => {
  // Times from a real 107-second render.
  const c = new ClipProgress();
  const t0 = 1_000_000;
  const at = (sec: number) => c.at(t0 + sec * 1000);
  assert.equal(at(0), 0);
  c.read('got prompt', t0);
  c.read('Requested to load WanVAE', t0 + 1_000);
  c.read('  0%|          | 0/3 [00:00<?, ?it/s]', t0 + 9_000);
  for (const [i, sec] of [24, 34, 44].entries())
    c.read(`33%|███▎      | ${i + 1}/3 [00:29<00:58]`, t0 + sec * 1000);
  let last = 0;
  for (let sec = 44; sec <= 107; sec += 3) {
    const f = at(sec);
    assert.ok(f >= last && f < 1);
    // within a fifth of the bar of where the clock really is
    assert.ok(Math.abs(f - sec / 107) < 0.2, `${sec}s showed ${f}`);
    last = f;
  }
  c.read('Prompt executed in 107 seconds', t0 + 107_000);
  assert.equal(at(107), 1);
  c.read('got prompt', t0 + 200_000);
  assert.equal(at(200), 0);
});

test('estimates by how busy the GPU is', () => {
  const e = estimate(100, 60, 0.17);
  assert.equal(e.clipsPerHour, 36);
  assert.ok(Math.abs(e.rows[2].usdPerDay - 8.64) < 1e-9);
  assert.ok(Math.abs(e.rows[0].usdPerDay - 0.864) < 1e-9);
  assert.ok(Math.abs(e.rows[2].powerUsdPerDay! - 0.2448) < 1e-9);
  assert.equal(estimate(700, null, 0.17).tooSlow, true);
});

test('downloads resume after a drop, and damaged files are refused', async () => {
  const body = Buffer.alloc(300_000, 7);
  const ranges: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    ranges.push(req.headers.range);
    const from = Number(/bytes=(\d+)/.exec(req.headers.range ?? '')?.[1] ?? 0);
    res.writeHead(from ? 206 : 200, { 'content-length': body.length - from });
    if (ranges.length === 1) {
      res.write(body.subarray(0, 100_000), () => setTimeout(() => res.destroy(), 50));
    } else res.end(body.subarray(from));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const dir = await mkdtemp(join(tmpdir(), 'loar-dl-'));
  const d = {
    name: 'f',
    url: `http://127.0.0.1:${(server.address() as any).port}/f`,
    bytes: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
  };
  const signal = new AbortController().signal;
  try {
    await download(d, join(dir, 'f'), () => {}, signal, 1);
    assert.ok((await readFile(join(dir, 'f'))).equals(body));
    assert.equal(ranges[0], undefined);
    assert.match(ranges[1]!, /^bytes=[1-9]/);
    await assert.rejects(
      download({ ...d, sha256: '0'.repeat(64) }, join(dir, 'g'), () => {}, signal, 1),
      /damaged/
    );
    await assert.rejects(readFile(join(dir, 'g')));
    await writeFile(join(dir, 'h.part'), Buffer.alloc(400_000)); // longer than the real file
    await download(d, join(dir, 'h'), () => {}, signal, 1);
  } finally {
    server.close();
  }
});

function fakeWorker(agent?: (n: number) => Promise<void> | null) {
  const states: WorkerState[] = [];
  let running = 0,
    most = 0,
    starts = 0,
    disconnected = 0;
  let crash = () => {};
  const w = new Worker({
    retryMs: 5,
    startEngine: async () => {
      starts++;
      most = Math.max(most, ++running);
      let end = () => {};
      const exited = new Promise<void>((r) => (end = r));
      crash = end;
      return {
        url: 'http://x',
        exited,
        stop: async () => {
          running--;
          end();
        },
      };
    },
    runAgent: (_c, { signal }) =>
      agent?.(starts) ??
      new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true })),
    onChange: (s) => states.push(s.state),
    log: () => {},
    onDisconnected: () => disconnected++,
  });
  return {
    w,
    states,
    stats: () => ({ running, most, starts, disconnected }),
    crash: () => crash(),
  };
}
const cfg = { agentId: 'a', token: 't', serverUrl: 'https://x' };
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('pausing frees the GPU, and every reason must clear before it resumes', async () => {
  const f = fakeWorker();
  await f.w.setAccount(cfg);
  await tick();
  assert.equal(f.states.at(-1), 'waiting');
  await f.w.pause('in-use', true);
  await f.w.pause('user', true);
  assert.deepEqual([f.stats().running, f.states.at(-1)], [0, 'paused']);
  await f.w.pause('in-use', false);
  await tick();
  assert.equal(f.stats().running, 0);
  await f.w.pause('user', false);
  await tick();
  assert.equal(f.stats().running, 1);
  await f.w.shutdown();
  assert.equal(f.stats().running, 0);
});

test('knows every kind of job as its own render, so it is not taken for a game', async () => {
  const size = { width: 1024, height: 1024 };
  const jobs = [
    { workflow: 'wan22-5b-fast-t2v', params: { ...size, length: 121 } },
    { workflow: 'z-image-turbo', params: size },
    { workflow: 'ace-step-1.5', params: { seconds: 60 } },
    { workflow: 'kokoro-82m', params: { text: 'hi' } },
    { workflow: 'blender-storyboard', params: { shots: 3 } },
  ];
  // A new kind must be added here, and to Worker.
  assert.deepEqual(jobs.map((j) => kindOf(j.workflow)).sort(), Object.keys(OUTPUT).sort());
  for (const job of jobs) {
    for (const shared of ['', 'shared ']) {
      const states: WorkerState[] = [];
      let say = (_: string) => {};
      const w = new Worker({
        startEngine: async () => ({
          url: 'http://x',
          exited: new Promise<void>(() => {}),
          stop: async () => {},
        }),
        runAgent: (_c, { signal, log }) => {
          say = log;
          return new Promise<void>((r) => signal.addEventListener('abort', () => r()));
        },
        onChange: (s) => states.push(s.state),
        log: () => {},
        onDisconnected: () => {},
      });
      await w.setAccount(cfg);
      await tick(5);
      say(shared + describeJob({ id: 'own_13cb2bfe', ...job } as never));
      assert.equal(states.at(-1), 'rendering', job.workflow);
      say('panel 1 of 3');
      say('rendered in 20s, uploading');
      assert.equal(states.at(-1), 'rendering', job.workflow);
      say('clip own_13cb: done');
      assert.equal(states.at(-1), 'waiting', job.workflow);
      await w.shutdown();
    }
  }
});

test('rapid pausing never runs two engines', async () => {
  const f = fakeWorker();
  void f.w.setAccount(cfg);
  for (let i = 0; i < 21; i++) void f.w.pause('user', i % 2 === 0);
  await tick();
  await f.w.pause('user', false);
  await tick();
  assert.deepEqual([f.stats().running, f.stats().most], [1, 1]);
  await f.w.shutdown();
});

test('restarts after a crash', async () => {
  const f = fakeWorker();
  await f.w.setAccount(cfg);
  await tick();
  f.crash();
  await tick(60);
  assert.ok(f.states.includes('error'));
  assert.deepEqual([f.stats().starts, f.states.at(-1)], [2, 'waiting']);
  await f.w.shutdown();
});

test('stops when the GPU is removed on the website', async () => {
  const f = fakeWorker(() => Promise.reject(Object.assign(new Error('gone'), { status: 401 })));
  await f.w.setAccount(cfg);
  await tick(60);
  assert.deepEqual(f.stats(), { running: 0, most: 1, starts: 1, disconnected: 1 });
});

test('a file held by antivirus is moved once it is let go', async () => {
  const fail = (code: string) => Object.assign(new Error(code), { code });
  const signal = new AbortController().signal;
  let calls = 0;
  await moveFile(
    'a',
    'b',
    signal,
    async () => {
      if (++calls < 4) throw fail('EPERM');
    },
    1
  );
  assert.equal(calls, 4);
  calls = 0;
  const never = (code: string) =>
    moveFile('a', 'b', signal, async () => (calls++, Promise.reject(fail(code))), 1);
  await assert.rejects(never('EPERM'), /EPERM/);
  assert.equal(calls, 15);
  calls = 0;
  await assert.rejects(never('ENOENT'), /ENOENT/); // waiting won't help
  assert.equal(calls, 1);
});

test('updates install only between clips, with nobody there, and once', () => {
  const ok = {
    ready: '2',
    tried: null,
    busy: false,
    work: 'waiting' as WorkerState,
    idleSeconds: 300,
    awaySeconds: 300,
  };
  assert.equal(canInstallNow(ok), true);
  assert.equal(canInstallNow({ ...ok, work: 'paused' }), true);
  for (const no of [
    { ready: null },
    { tried: '2' },
    { busy: true },
    { work: 'rendering' as WorkerState },
    { work: 'starting' as WorkerState },
    { idleSeconds: 299 },
  ])
    assert.equal(canInstallNow({ ...ok, ...no }), false);
});
