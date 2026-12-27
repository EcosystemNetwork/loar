#!/usr/bin/env tsx
/**
 * LOAR Smoke Harness
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs a full end-to-end journey across every testable layer:
 *
 *   server    → health, CORS, tRPC health check, sign-in methods
 *   auth      → email code → verify → session token
 *   universe  → list, create, read-back via Firestore
 *   storage   → uploadDirect, resolve, getManifest
 *   ai        → model list, optional generation (requires FAL_KEY)
 *
 * Usage:
 *   pnpm smoke                           # all layers, localhost defaults
 *   SERVER_URL=https://api.loar.fun pnpm smoke
 *   SMOKE_LAYER=auth pnpm smoke         # single layer
 *   pnpm smoke --json                    # CI output
 *
 * Exit codes:
 *   0 — all checks passed (skipped checks do not count as failures)
 *   1 — one or more checks failed
 */

import { config as loadEnv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Load root .env so smoke inherits CORS_ORIGIN etc.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, '../../.env') });

import { loadConfig } from './config.ts';
import { Reporter } from './reporter.ts';
import { runServerLayer } from './layers/server.ts';
import { runAuthLayer } from './layers/auth.ts';
import { runUniverseLayer } from './layers/universe.ts';
import { runStorageLayer } from './layers/storage.ts';
import { runGenerationLayer } from './layers/generation.ts';
import { runAdminLayer } from './layers/admin.ts';
import { runEditingLayer } from './layers/editing.ts';
import { runVoiceStudioLayer } from './layers/voice-studio.ts';
import { runByokLayer } from './layers/byok.ts';
import { runModelMatrixLayer } from './layers/model-matrix.ts';
import { runModelMatrixLiveLayer } from './layers/model-matrix-live.ts';

async function main() {
  const cfg = loadConfig();
  const reporter = new Reporter({ json: cfg.json, quiet: cfg.quiet });

  reporter.header(cfg.serverUrl);

  // Shared state passed between layers
  let jwt = '';
  let accountId = '';

  const only = cfg.layer?.toLowerCase();

  // ── Layer 1: server ─────────────────────────────────────────────────────────
  if (!only || only === 'server') {
    reporter.beginLayer('server', 'Health, CORS, sign-in methods');
    const checks = await runServerLayer(cfg);
    reporter.recordLayer({
      layer: 'server',
      title: 'Health, CORS, sign-in methods',
      checks,
      skipped: false,
    });
  }

  // ── Layer 2: auth ────────────────────────────────────────────────────────────
  if (!only || only === 'auth') {
    reporter.beginLayer('auth', 'Email code → session token');
    const result = await runAuthLayer(cfg);
    jwt = result.token;
    accountId = result.address;
    reporter.recordLayer({
      layer: 'auth',
      title: 'Email code → session token',
      checks: result.checks,
      skipped: false,
    });
  }

  // ── Layer 3: universe ────────────────────────────────────────────────────────
  if (!only || only === 'universe') {
    reporter.beginLayer('universe', 'Firestore CRUD');
    const result = await runUniverseLayer(cfg, jwt, accountId);
    reporter.recordLayer({
      layer: 'universe',
      title: 'Firestore CRUD',
      checks: result.checks,
      skipped: false,
    });
  }

  // ── Layer 4: storage ─────────────────────────────────────────────────────────
  if (!only || only === 'storage') {
    reporter.beginLayer('storage', 'Upload, resolve, manifest');
    const result = await runStorageLayer(cfg, jwt);
    reporter.recordLayer({
      layer: 'storage',
      title: 'Upload, resolve, manifest',
      checks: result.checks,
      skipped: false,
    });
  }

  // ── Layer 5: ai (generation) ─────────────────────────────────────────────────
  if (!only || only === 'ai' || only === 'generation') {
    reporter.beginLayer('ai', 'Model list + optional generation');
    const result = await runGenerationLayer(cfg, jwt);
    reporter.recordLayer({
      layer: 'ai',
      title: 'Model list + optional generation',
      checks: result.checks,
      skipped: false,
    });
  }

  // ── Layer 6: admin + ops ─────────────────────────────────────────────────────
  // Metrics shape, admin auth gates, public DMCA endpoint. Only runs when the
  // auth layer produced a JWT — otherwise there's nothing to test auth against.
  if (!only || only === 'admin' || only === 'ops') {
    reporter.beginLayer('admin', 'Metrics + admin auth gates + DMCA');
    const checks = await runAdminLayer(cfg, {
      userToken: jwt,
      // Optional: an already-minted admin token from env lets the smoke verify
      // getConfig succeeds end-to-end. Without it, the smoke still verifies the
      // auth gate works (unauth → denied, user → denied).
      adminToken: process.env.SMOKE_ADMIN_TOKEN,
    });
    reporter.recordLayer({
      layer: 'admin',
      title: 'Metrics + admin auth gates + DMCA',
      checks,
      skipped: false,
    });
  }

  // ── Layer 7: editing (PRDs 1-10: edit canvas, workflows, lineage, etc.) ─────
  if (!only || only === 'editing') {
    reporter.beginLayer('editing', 'PRD 1-10: edit canvas, workflows, lineage');
    const result = await runEditingLayer(cfg, jwt);
    reporter.recordLayer({
      layer: 'editing',
      title: 'PRD 1-10: edit canvas, workflows, lineage',
      checks: result.checks,
      skipped: false,
    });
  }

  // ── Layer 8: voice-studio (voiceLibrary, dubbing, multilingualDub) ────────
  if (!only || only === 'voice' || only === 'voice-studio') {
    reporter.beginLayer('voice-studio', 'voiceLibrary + dubbing + multilingualDub');
    const result = await runVoiceStudioLayer(cfg, jwt);
    reporter.recordLayer({
      layer: 'voice-studio',
      title: 'voiceLibrary + dubbing + multilingualDub',
      checks: result.checks,
      skipped: false,
    });
  }

  // ── Layer 9: byok / metering / recommendations (2026-05-17 landing) ──────
  if (!only || only === 'byok') {
    reporter.beginLayer('byok', 'providers + watchSessions + recommendations + captions translate');
    const result = await runByokLayer(cfg, jwt);
    reporter.recordLayer({
      layer: 'byok',
      title: 'providers + watchSessions + recommendations + captions translate',
      checks: result.checks,
      skipped: false,
    });
  }

  // ── Layer 10: model-matrix (registries + dispatchers + adapters) ─────────
  if (!only || only === 'model-matrix' || only === 'matrix') {
    reporter.beginLayer('model-matrix', 'registries + dispatchers + adapters integrity');
    const result = await runModelMatrixLayer();
    reporter.recordLayer({
      layer: 'model-matrix',
      title: 'registries + dispatchers + adapters integrity',
      checks: result.checks,
      skipped: false,
    });
  }

  // ── Layer 11: model-matrix-live (real provider round-trips, opt-in) ──────
  // Only runs when SMOKE_LAYER targets it explicitly OR when the full suite
  // runs AND SMOKE_LIVE=1 is set. Defaults to no-op so `pnpm smoke` is safe.
  if (
    only === 'model-matrix-live' ||
    only === 'matrix-live' ||
    (!only && (process.env.SMOKE_LIVE === '1' || process.env.SMOKE_LIVE_PAID === '1'))
  ) {
    reporter.beginLayer('model-matrix-live', 'real provider round-trips (opt-in)');
    const result = await runModelMatrixLiveLayer();
    reporter.recordLayer({
      layer: 'model-matrix-live',
      title: 'real provider round-trips (opt-in)',
      checks: result.checks,
      skipped: false,
    });
  }

  // ── Summary ───────────────────────────────────────────────────────────────────
  const { ok } = reporter.summary();
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error('\nFatal error in smoke harness:', err instanceof Error ? err.message : err);
  process.exit(1);
});
