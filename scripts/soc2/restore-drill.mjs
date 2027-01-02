#!/usr/bin/env node
/**
 * Non-destructive Firestore backup restore drill.
 *
 * Local synthetic mode only: two Firestore emulators on loopback, synthetic
 * documents, restore into an isolated target project. Never talks to
 * production Firestore, GCS, or api.loar.fun.
 *
 * Usage:
 *   node scripts/soc2/restore-drill.mjs --local-synthetic --isolated-target
 *   node scripts/soc2/restore-drill.mjs --self-test-guards
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');

const PRODUCTION_HOST_MARKERS = [
  'api.loar.fun',
  'loar.fun',
  'mcp.loar.fun',
  'firestore.googleapis.com',
  'googleapis.com',
  'firebaseio.com',
  'firebasestorage.app',
];

const PRODUCTION_PROJECT_MARKERS = ['loar-db', 'loar-prod', 'loar-production'];

const SOURCE_PROJECT = 'demo-loar-drill-source';
const TARGET_PROJECT = 'demo-loar-drill-target';
const SOURCE_PORT = 18080;
const TARGET_PORT = 18081;

function parseArgs(argv) {
  const flags = new Set();
  const values = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (
      arg === '--local-synthetic' ||
      arg === '--isolated-target' ||
      arg === '--self-test-guards'
    ) {
      flags.add(arg);
    } else if (arg.startsWith('--') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      values[arg] = argv[++i];
    } else if (arg.startsWith('--')) {
      flags.add(arg);
    }
  }
  return { flags, values };
}

function fail(message, code = 1) {
  console.error(`[restore-drill] REFUSED: ${message}`);
  process.exit(code);
}

function isLoopback(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function checkSafeTarget({ host, projectId, mode }) {
  if (mode && mode !== 'local-synthetic') return `mode "${mode}" is not allowed`;
  if (!host || !isLoopback(host)) return `target host must be loopback, got "${host ?? ''}"`;
  const hostLower = String(host).toLowerCase();
  for (const marker of PRODUCTION_HOST_MARKERS) {
    if (hostLower.includes(marker)) return `target host looks like production (${marker})`;
  }
  if (!projectId || !projectId.startsWith('demo-')) {
    return `isolated target project must start with "demo-", got "${projectId ?? ''}"`;
  }
  for (const marker of PRODUCTION_PROJECT_MARKERS) {
    if (projectId === marker || projectId.includes(marker)) {
      return `target project looks like production (${projectId})`;
    }
  }
  return null;
}

function assertSafeTarget(opts) {
  const reason = checkSafeTarget(opts);
  if (reason) fail(reason);
}

function assertNoProductionCredentials(env = process.env) {
  const banned = [
    'FIREBASE_SERVICE_ACCOUNT',
    'FIREBASE_SERVICE_ACCOUNT_PATH',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'FIRESTORE_BACKUP_BUCKET',
  ];
  for (const key of banned) {
    if (env[key] && String(env[key]).trim() !== '') {
      fail(
        `${key} is set. Unset production credentials before the local drill so the process cannot write production.`
      );
    }
  }
  if (env.FIRESTORE_EMULATOR_HOST) {
    const host = env.FIRESTORE_EMULATOR_HOST.split(':')[0];
    if (!isLoopback(host)) {
      fail(`FIRESTORE_EMULATOR_HOST must be loopback, got ${env.FIRESTORE_EMULATOR_HOST}`);
    }
  }
}

function selfTestGuards() {
  const cases = [
    [{ host: 'api.loar.fun', projectId: TARGET_PROJECT, mode: 'local-synthetic' }, true],
    [
      { host: 'firestore.googleapis.com', projectId: TARGET_PROJECT, mode: 'local-synthetic' },
      true,
    ],
    [{ host: '127.0.0.1', projectId: 'loar-db', mode: 'local-synthetic' }, true],
    [{ host: '127.0.0.1', projectId: 'my-real-project', mode: 'local-synthetic' }, true],
    [{ host: '127.0.0.1', projectId: TARGET_PROJECT, mode: 'production' }, true],
    [{ host: '127.0.0.1', projectId: TARGET_PROJECT, mode: 'local-synthetic' }, false],
  ];
  let failed = 0;
  for (const [opts, shouldRefuse] of cases) {
    const reason = checkSafeTarget(opts);
    const refused = Boolean(reason);
    if (refused !== shouldRefuse) {
      console.error('[restore-drill] guard self-test mismatch', opts, reason);
      failed++;
    } else {
      console.log(
        `[restore-drill] guard ${shouldRefuse ? 'refused' : 'allowed'}: ${JSON.stringify(opts)}`
      );
    }
  }
  if (failed) fail(`guard self-test failed (${failed})`);
  console.log('[restore-drill] guard self-test passed');
}

function waitForPort(port, timeoutMs = 90000) {
  const start = Date.now();
  return new Promise((resolveWait, reject) => {
    const tryOnce = () => {
      const socket = net.connect({ host: '127.0.0.1', port }, () => {
        socket.end();
        resolveWait();
      });
      socket.on('error', () => {
        socket.destroy();
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timed out waiting for 127.0.0.1:${port}`));
        } else {
          setTimeout(tryOnce, 250);
        }
      });
    };
    tryOnce();
  });
}

async function waitForEmulator(port, projectId, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(
        `http://127.0.0.1:${port}/v1/projects/${projectId}/databases/(default)/documents`,
        { headers: { Authorization: 'Bearer owner' } }
      );
      if (res.ok || res.status === 404) return;
    } catch {
      // emulator still starting
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Firestore emulator on ${port} did not become ready`);
}

function writeEmulatorConfig(dir, firestorePort, hubPort, loggingPort) {
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(ROOT, 'firestore.rules'), join(dir, 'firestore.rules'));
  const configPath = join(dir, 'firebase.json');
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        firestore: { rules: 'firestore.rules' },
        emulators: {
          firestore: { host: '127.0.0.1', port: firestorePort },
          hub: { host: '127.0.0.1', port: hubPort },
          logging: { host: '127.0.0.1', port: loggingPort },
          ui: { enabled: false },
        },
      },
      null,
      2
    )
  );
  return configPath;
}

function startEmulator({ projectId, port, hubPort, loggingPort, workDir }) {
  const configPath = writeEmulatorConfig(workDir, port, hubPort, loggingPort);
  const child = spawn(
    'npx',
    [
      '--yes',
      'firebase-tools@13',
      'emulators:start',
      '--only',
      'firestore',
      '--project',
      projectId,
      '--config',
      configPath,
    ],
    {
      cwd: workDir,
      env: {
        ...process.env,
        FIRESTORE_EMULATOR_HOST: `127.0.0.1:${port}`,
        GCLOUD_PROJECT: projectId,
        FIREBASE_SERVICE_ACCOUNT: '',
        FIREBASE_SERVICE_ACCOUNT_PATH: '',
        GOOGLE_APPLICATION_CREDENTIALS: '',
        FIRESTORE_BACKUP_BUCKET: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    }
  );
  child.stdout.on('data', (buf) => process.stdout.write(`[emulator ${port}] ${buf}`));
  child.stderr.on('data', (buf) => process.stderr.write(`[emulator ${port}] ${buf}`));
  return child;
}

async function emulatorFetch(port, projectId, path, options = {}) {
  const url = `http://127.0.0.1:${port}/v1/projects/${projectId}/databases/(default)/documents${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: 'Bearer owner',
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      `Emulator ${projectId} ${options.method || 'GET'} ${path} -> ${res.status} ${text}`
    );
  }
  return text ? JSON.parse(text) : null;
}

function encodeFields(obj) {
  const fields = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string') fields[key] = { stringValue: value };
    else if (typeof value === 'number' && Number.isInteger(value)) {
      fields[key] = { integerValue: String(value) };
    } else if (typeof value === 'boolean') fields[key] = { booleanValue: value };
    else fields[key] = { stringValue: String(value) };
  }
  return { fields };
}

function decodeFields(doc) {
  const out = { id: doc.name.split('/').pop() };
  for (const [key, value] of Object.entries(doc.fields || {})) {
    if ('stringValue' in value) out[key] = value.stringValue;
    else if ('integerValue' in value) out[key] = Number(value.integerValue);
    else if ('booleanValue' in value) out[key] = value.booleanValue;
    else out[key] = JSON.stringify(value);
  }
  return out;
}

const SYNTHETIC = {
  drillUsers: [
    { id: 'user-synth-1', email: 'synth-user-1@example.test', role: 'creator' },
    { id: 'user-synth-2', email: 'synth-user-2@example.test', role: 'viewer' },
  ],
  drillContent: [
    { id: 'content-synth-1', title: 'Synthetic episode', universeId: '0xsynthetic' },
    { id: 'content-synth-2', title: 'Synthetic wiki', universeId: '0xsynthetic' },
  ],
  canonEmbeddings: [
    { id: 'canon-synth-1', hash: 'abc123', note: 'synthetic canon vector placeholder' },
  ],
};

async function seed(port, projectId) {
  for (const [collection, docs] of Object.entries(SYNTHETIC)) {
    for (const doc of docs) {
      const { id, ...fields } = doc;
      await emulatorFetch(port, projectId, `/${collection}?documentId=${id}`, {
        method: 'POST',
        body: JSON.stringify(encodeFields(fields)),
      });
    }
  }
}

async function dumpCollection(port, projectId, collection) {
  const listed = await emulatorFetch(port, projectId, `/${collection}`);
  return (listed.documents || []).map(decodeFields).sort((a, b) => a.id.localeCompare(b.id));
}

async function snapshot(port, projectId) {
  const data = {};
  for (const collection of Object.keys(SYNTHETIC)) {
    data[collection] = await dumpCollection(port, projectId, collection);
  }
  return data;
}

function snapshotHash(data) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

async function restoreSnapshot(port, projectId, data) {
  for (const [collection, docs] of Object.entries(data)) {
    for (const doc of docs) {
      const { id, ...fields } = doc;
      await emulatorFetch(port, projectId, `/${collection}?documentId=${id}`, {
        method: 'POST',
        body: JSON.stringify(encodeFields(fields)),
      });
    }
  }
}

function countDocs(data) {
  return Object.values(data).reduce((n, docs) => n + docs.length, 0);
}

async function stopChild(child) {
  if (!child || !child.pid) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      return;
    }
  }
  await new Promise((r) => setTimeout(r, 1500));
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // already exited
  }
}

async function runLocalSynthetic() {
  assertNoProductionCredentials();
  assertSafeTarget({ host: '127.0.0.1', projectId: SOURCE_PROJECT, mode: 'local-synthetic' });
  assertSafeTarget({ host: '127.0.0.1', projectId: TARGET_PROJECT, mode: 'local-synthetic' });

  const work = join(tmpdir(), `loar-restore-drill-${Date.now()}`);
  mkdirSync(work, { recursive: true });
  const evidenceDir = join(ROOT, 'docs/soc2/evidence');
  mkdirSync(evidenceDir, { recursive: true });

  const startedAt = new Date().toISOString();
  let sourceProc;
  let targetProc;
  const log = {
    drillId: `local-synthetic-${startedAt}`,
    kind: 'local-synthetic',
    startedAt,
    productionDataTouched: false,
    productionWritten: false,
    sourceProject: SOURCE_PROJECT,
    targetProject: TARGET_PROJECT,
    sourceHost: `127.0.0.1:${SOURCE_PORT}`,
    targetHost: `127.0.0.1:${TARGET_PORT}`,
    steps: [],
  };

  const step = (name, result, extra = {}) => {
    log.steps.push({ name, result, ...extra });
    console.log(`[restore-drill] ${name}: ${result}`);
  };

  try {
    selfTestGuards();
    step('guard-self-test', 'pass');

    sourceProc = startEmulator({
      projectId: SOURCE_PROJECT,
      port: SOURCE_PORT,
      hubPort: 14400,
      loggingPort: 14500,
      workDir: join(work, 'source'),
    });
    await waitForPort(SOURCE_PORT);
    await waitForEmulator(SOURCE_PORT, SOURCE_PROJECT);
    step('source-emulator-started', 'pass');

    await seed(SOURCE_PORT, SOURCE_PROJECT);
    const sourceBefore = await snapshot(SOURCE_PORT, SOURCE_PROJECT);
    const sourceHash = snapshotHash(sourceBefore);
    step('synthetic-seed', 'pass', { documents: countDocs(sourceBefore), hash: sourceHash });

    const backupPath = join(work, 'snapshot.json');
    writeFileSync(backupPath, JSON.stringify(sourceBefore, null, 2));
    step('local-snapshot-written', 'pass', { path: 'tmpdir (not committed)' });

    targetProc = startEmulator({
      projectId: TARGET_PROJECT,
      port: TARGET_PORT,
      hubPort: 14401,
      loggingPort: 14501,
      workDir: join(work, 'target'),
    });
    await waitForPort(TARGET_PORT);
    await waitForEmulator(TARGET_PORT, TARGET_PROJECT);
    step('isolated-target-emulator-started', 'pass');

    const backup = JSON.parse(readFileSync(backupPath, 'utf8'));
    await restoreSnapshot(TARGET_PORT, TARGET_PROJECT, backup);
    const restored = await snapshot(TARGET_PORT, TARGET_PROJECT);
    const restoredHash = snapshotHash(restored);
    if (restoredHash !== sourceHash) {
      throw new Error(`hash mismatch source=${sourceHash} restored=${restoredHash}`);
    }
    step('isolated-restore', 'pass', {
      documents: countDocs(restored),
      hash: restoredHash,
    });

    const sourceAfter = await snapshot(SOURCE_PORT, SOURCE_PROJECT);
    if (snapshotHash(sourceAfter) !== sourceHash) {
      throw new Error('source data changed during restore');
    }
    step('source-unchanged', 'pass');

    log.finishedAt = new Date().toISOString();
    log.outcome = 'pass';
    log.note =
      'Local synthetic drill only. This is not a restore of a production backup and did not contact production.';

    const evidencePath = join(evidenceDir, 'restore-drill-local-synthetic.json');
    writeFileSync(evidencePath, JSON.stringify(log, null, 2) + '\n');
    console.log(`[restore-drill] evidence written to ${evidencePath}`);
    console.log('[restore-drill] PASS (local synthetic, isolated target, production untouched)');
  } catch (err) {
    log.finishedAt = new Date().toISOString();
    log.outcome = 'fail';
    log.error = String(err && err.message ? err.message : err);
    const evidencePath = join(evidenceDir, 'restore-drill-local-synthetic.json');
    writeFileSync(evidencePath, JSON.stringify(log, null, 2) + '\n');
    console.error('[restore-drill] FAIL', err);
    process.exitCode = 1;
  } finally {
    await stopChild(sourceProc);
    await stopChild(targetProc);
    if (existsSync(work)) rmSync(work, { recursive: true, force: true });
  }
}

async function main() {
  const { flags, values } = parseArgs(process.argv.slice(2));

  if (values['--target-host'] || values['--project-id'] || flags.has('--production')) {
    assertSafeTarget({
      host: values['--target-host'] || '127.0.0.1',
      projectId: values['--project-id'] || TARGET_PROJECT,
      mode: flags.has('--production') ? 'production' : 'local-synthetic',
    });
  }

  if (flags.has('--self-test-guards')) {
    assertNoProductionCredentials();
    selfTestGuards();
    return;
  }

  if (!flags.has('--local-synthetic') || !flags.has('--isolated-target')) {
    fail(
      'pass --local-synthetic and --isolated-target. Production restore is owner-only and is not this script.'
    );
  }

  await runLocalSynthetic();
}

main()
  .then(() => {
    process.exit(process.exitCode || 0);
  })
  .catch((err) => {
    console.error('[restore-drill] Fatal:', err);
    process.exit(1);
  });
