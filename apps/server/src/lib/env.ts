import { z } from 'zod';

const VALID_STORAGE_PROVIDERS = ['pinata', 'lighthouse', 'firebase'] as const;

const envSchema = z.object({
  // ── Core ──────────────────────────────────────────────────────────────────
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z
    .string()
    .default('3000')
    .transform((v) => parseInt(v, 10)),

  // ── Auth ──────────────────────────────────────────────────────────────────
  SIWE_JWT_SECRET: z
    .string()
    .min(
      64,
      'SIWE_JWT_SECRET must be at least 64 characters (256-bit). Generate with: openssl rand -hex 32'
    ),
  /** Single URL or comma-separated list (e.g. "https://loar.fun,https://staging.loar.fun") */
  CORS_ORIGIN: z.string().optional(),

  // ── Firebase ──────────────────────────────────────────────────────────────
  // At least one credential source required in production
  FIREBASE_SERVICE_ACCOUNT: z.string().optional(),
  FIREBASE_SERVICE_ACCOUNT_PATH: z.string().optional(),
  FIREBASE_STORAGE_BUCKET: z.string().optional(),
  FIREBASE_STORAGE_TOKEN_SECRET: z.string().min(32).optional(),

  // ── Admin ─────────────────────────────────────────────────────────────────
  ADMIN_WALLET: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'ADMIN_WALLET must be an account ID (0x + 40 hex characters)')
    .optional(),
  ADMIN_ADDRESSES: z.string().optional(), // comma-separated account IDs

  KMS_REGION: z.string().default('us-east-1'),
  PROVIDER_KEY_KMS_KEY_ID: z.string().optional(),
  PROVIDER_KEY_MASTER_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .optional(),

  // ── Redis (required for production — rate limiting, job queue, circuit breakers) ──
  REDIS_URL: z.string().url('REDIS_URL must be a valid URL (redis://...)').optional(),

  // ── Reverse proxy ───────────────────────────────────────────────────────
  // Set to 'true' when behind a trusted reverse proxy (Railway, Fly,
  // nginx). Without this, the rate limiter keys on the socket remote address
  // — which on hosted platforms is the load balancer's IP, collapsing every
  // client into one bucket.
  TRUST_PROXY: z.enum(['true', 'false']).optional(),

  // ── Scaling ─────────────────────────────────────────────────────────────
  MAX_CONCURRENT_GENERATIONS: z.string().default('100'),
  MAX_QUEUED_GENERATIONS: z.string().default('400'),
  WORKER_CONCURRENCY: z.string().default('5'),

  // ── Credits ──
  // Credit spend limits per UTC day (services/credits/funds.ts, docs/credits.md)
  CREDITS_DAILY_NEW_BUYER_CAP: z.string().optional(),
  CREDITS_DAILY_USER_CAP: z.string().optional(),
  CREDITS_DAILY_PLATFORM_CAP: z.string().optional(),
  CREDITS_DAILY_FREE_CAP: z.string().optional(),

  // ── AI services ───────────────────────────────────────────────────────────
  FAL_KEY: z.string().optional(),
  GOOGLE_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  MESHY_API_KEY: z.string().optional(),
  ELEVENLABS_API_KEY: z.string().optional(),
  BYTEDANCE_API_KEY: z.string().optional(),
  ZAI_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  /** Nebius Token Factory. Platform key for the AI showrunner. */
  NEBIUS_API_KEY: z.string().optional(),
  /** Nimble web search, for NPCs whose team turned search on. */
  NIMBLE_API_KEY: z.string().optional(),
  /** Comma-separated emails that may use NPCs. Unset = nobody. */
  NPC_ALLOWED_EMAILS: z.string().optional(),
  /** Lines of NPC dialogue one developer account gets an hour, all its players together. */
  NPC_LINES_PER_HOUR: z.string().optional(),
  TRIPO_API_KEY: z.string().optional(),
  DEEPGRAM_API_KEY: z.string().optional(),
  CARTESIA_API_KEY: z.string().optional(),
  DEEPGRAM_SERVER_API_KEY: z.string().optional(),
  DEEPGRAM_TTS_MODEL: z.string().optional(),
  DEEPGRAM_STT_MODEL: z.string().optional(),
  ASSEMBLYAI_API_KEY: z.string().optional(),
  MINIMAX_API_KEY: z.string().optional(),

  // ── 3D storyboards (apps/storyboard-worker) — feature is off without both ──
  STORYBOARD_WORKER_URL: z.string().optional(),
  STORYBOARD_WORKER_SECRET: z.string().optional(),

  // ── Per-call cost ceilings (USD; admin can set per modality) ────────────
  MAX_LLM_CALL_USD: z.string().optional(),
  MAX_VLM_CALL_USD: z.string().optional(),
  MAX_IMAGE_CALL_USD: z.string().optional(),
  MAX_VIDEO_CALL_USD: z.string().optional(),
  MAX_AUDIO_CALL_USD: z.string().optional(),
  MAX_THREED_CALL_USD: z.string().optional(),

  // ── Per-provider concurrency caps (semaphore depths) ────────────────────
  OPENAI_CONCURRENCY: z.string().optional(),
  GEMINI_CONCURRENCY: z.string().optional(),
  ELEVENLABS_CONCURRENCY: z.string().optional(),
  BYTEDANCE_CONCURRENCY: z.string().optional(),
  ZAI_CONCURRENCY: z.string().optional(),
  FAL_CONCURRENCY: z.string().optional(),
  GROQ_CONCURRENCY: z.string().optional(),
  DEEPGRAM_CONCURRENCY: z.string().optional(),
  ASSEMBLYAI_CONCURRENCY: z.string().optional(),
  MESHY_CONCURRENCY: z.string().optional(),
  TRIPO_CONCURRENCY: z.string().optional(),
  MINIMAX_CONCURRENCY: z.string().optional(),

  // ── Smoke harness opt-ins (default off) ──────────────────────────────────
  SMOKE_LIVE: z.string().optional(),
  SMOKE_LIVE_PAID: z.string().optional(),

  // ── Cost tracker / margin monitoring (admin-only) ───────────────────────
  /** Target gross margin (revenue - cost)/revenue. Default 0.30 (30%). */
  COST_MARGIN_TARGET: z.string().default('0.30'),
  /** Opt-in background alert sweep (margin + daily cap). Set on ONE replica. */
  COST_ALERT_ENABLED: z.enum(['true', 'false']).optional(),
  /** Sweep interval in ms (min 60_000). */
  COST_ALERT_INTERVAL_MS: z.string().default('600000'),
  /** Minimum minutes between repeat alerts for the same rule. */
  COST_ALERT_COOLDOWN_MIN: z.string().default('30'),
  /** Hard daily platform cost cap. When today's spend ≥ this, paid APIs fail. */
  COST_DAILY_PLATFORM_CAP_USD: z.string().optional(),
  /** Controls cache TTL (ms). Admin mutations invalidate immediately. */
  COST_CONTROLS_CACHE_MS: z.string().default('30000'),

  // ── VLM subsystem (see docs/prd-vlm-subsystem.md) ───────────────────────
  VLM_WORKER_DISABLED: z.enum(['true', 'false']).optional(),
  VLM_WORKER_CONCURRENCY: z.string().default('3'),
  VLM_AUTO_EXTRACT: z.enum(['true', 'false']).optional(),
  VLM_AUTO_HIDE_HIGH_RISK: z.enum(['true', 'false']).optional(),
  VLM_EMBEDDINGS: z.enum(['true', 'false']).optional(),
  /** MongoDB Atlas model API key (Voyage embeddings). Not a database URI. */
  MONGODB_MODEL_API_KEY: z.string().optional(),
  VLM_EXTRACT_PER_USER_PER_HOUR: z.string().default('10'),
  VLM_USER_MONTHLY_USD: z.string().default('5'),
  VLM_CROSS_MODEL: z.enum(['true', 'false']).optional(),
  VLM_CONTINUOUS_FILM: z.enum(['true', 'false']).optional(),
  VLM_AUTOPLAY_MAX_PER_DAY: z.string().default('10'),
  VLM_AUTOPLAY_BUDGET_USD: z.string().default('20'),
  VLM_AUTOPLAY_REQUIRE_VOTE: z.enum(['true', 'false']).optional(),
  CANON_BLOCK_ON_HIGH: z.enum(['true', 'false']).optional(),

  // ── Storage — Pinata ──────────────────────────────────────────────────────
  PINATA_JWT: z.string().optional(),
  PINATA_GATEWAY_URL: z.string().url('PINATA_GATEWAY_URL must be a valid URL').optional(),

  // ── Storage — Lighthouse ──────────────────────────────────────────────────
  LIGHTHOUSE_API_KEY: z.string().optional(),

  // ── Storage — priority ────────────────────────────────────────────────────
  STORAGE_PROVIDER_PRIORITY: z
    .string()
    .optional()
    .transform((v) => v ?? 'pinata,lighthouse,firebase')
    .refine((v) => v.split(',').every((p) => VALID_STORAGE_PROVIDERS.includes(p.trim() as never)), {
      message: `STORAGE_PROVIDER_PRIORITY must be a comma-separated list of: ${VALID_STORAGE_PROVIDERS.join(', ')}`,
    }),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const errors = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    console.error(`\n❌ Environment validation failed:\n${errors}\n`);
    console.error('Check apps/server/.env.example for required variables.\n');
    process.exit(1);
  }

  const env = result.data;

  // Production-specific checks
  if (env.NODE_ENV === 'production') {
    const prodErrors: string[] = [];

    if (!env.CORS_ORIGIN) {
      prodErrors.push('CORS_ORIGIN must be set in production (e.g. https://loar.fun)');
    }

    if (!env.FIREBASE_SERVICE_ACCOUNT && !env.FIREBASE_SERVICE_ACCOUNT_PATH) {
      prodErrors.push(
        'Either FIREBASE_SERVICE_ACCOUNT (JSON string) or FIREBASE_SERVICE_ACCOUNT_PATH (file path) is required in production'
      );
    }

    if (env.FIREBASE_STORAGE_BUCKET && !env.FIREBASE_STORAGE_TOKEN_SECRET) {
      prodErrors.push(
        'FIREBASE_STORAGE_TOKEN_SECRET must be set to at least 32 characters when Firebase Storage is enabled'
      );
    }

    // NOTE: PROVIDER_KEY_KMS_KEY_ID is deliberately NOT required here.
    //
    // services/provider-keys/crypto.ts is envelope-aware: seal() falls back to
    // AES-256-GCM under PROVIDER_KEY_MASTER_KEY when no KMS key is configured,
    // and unseal() only calls AWS for blobs carrying the `kms:v1:` prefix. So
    // KMS is an optional hardening step, not a functional dependency.
    //
    // Requiring it made the server refuse to boot in production, which took the
    // API down while no AWS account existed and `userProviderKeys` held zero
    // documents — i.e. it blocked every deploy to protect a feature with no
    // users and no stored data. Warn instead, so the security gap stays visible
    // without being fatal.
    //
    // Revisit when BYOK has real users: an env-var master key is readable by
    // anyone with Railway dashboard access, whereas a KMS key is not extractable.
    if (env.PROVIDER_KEY_MASTER_KEY && !env.PROVIDER_KEY_KMS_KEY_ID) {
      console.warn(
        '⚠️  BYOK provider keys are sealed with PROVIDER_KEY_MASTER_KEY (env var). ' +
          'Set PROVIDER_KEY_KMS_KEY_ID for HSM-backed envelope encryption before BYOK carries real user keys.'
      );
    }

    if (!env.ADMIN_ADDRESSES && !env.ADMIN_WALLET) {
      prodErrors.push(
        'At least one of ADMIN_ADDRESSES or ADMIN_WALLET must be set in production for admin authorization'
      );
    } else {
      // SRV-3: also verify that after trimming + regex-filtering, the
      // allowlist still contains at least one valid address. Prior behaviour
      // accepted " , , " or "0xGARBAGE" and yielded an empty list that only
      // failed at runtime on the first admin call.
      const ACCOUNT_ID_RE = /^0x[0-9a-fA-F]{40}$/;
      const candidates = [...(env.ADMIN_ADDRESSES ?? '').split(','), env.ADMIN_WALLET ?? '']
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && ACCOUNT_ID_RE.test(s));
      if (candidates.length === 0) {
        prodErrors.push(
          'ADMIN_ADDRESSES/ADMIN_WALLET are set but contain no valid account IDs (0x + 40 hex characters)'
        );
      }
    }

    // INF-4: MCP gateway key cache must have an independent, high-entropy
    // secret that is not reused as the session-JWT signing key.
    const mcpCacheSecret = process.env.MCP_KEY_CACHE_SECRET ?? '';
    if (!mcpCacheSecret || mcpCacheSecret.length < 32) {
      prodErrors.push(
        'MCP_KEY_CACHE_SECRET must be set to ≥32 bytes of entropy (openssl rand -hex 32)'
      );
    } else if (mcpCacheSecret === env.SIWE_JWT_SECRET) {
      prodErrors.push('MCP_KEY_CACHE_SECRET must not equal SIWE_JWT_SECRET (rotate independently)');
    }

    if (!env.REDIS_URL) {
      console.warn(
        '⚠️  REDIS_URL is not set — rate limiting, job queues, and circuit breakers will use in-memory fallbacks. ' +
          'This means no horizontal scaling and data loss on restart. Set REDIS_URL for production.'
      );
    }

    if (env.TRUST_PROXY !== 'true') {
      prodErrors.push(
        'TRUST_PROXY=true is required in production. Hosted platforms (Railway/Fly/nginx) ' +
          'terminate TLS at a load balancer; without this flag the rate limiter keys on the LB IP ' +
          'and collapses every client into a single bucket. Verify your reverse proxy strips ' +
          'client-supplied x-forwarded-for / x-real-ip headers before enabling.'
      );
    }

    if (prodErrors.length > 0) {
      console.error(`\n❌ Production environment checks failed:`);
      prodErrors.forEach((e) => console.error(`  - ${e}`));
      console.error('');
      process.exit(1);
    }
  }

  return env;
}
