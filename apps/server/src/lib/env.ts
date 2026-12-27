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
    .regex(/^0x[0-9a-fA-F]{40}$/, 'ADMIN_WALLET must be a valid Ethereum address (0x...)')
    .optional(),
  ADMIN_ADDRESSES: z.string().optional(), // comma-separated 0x addresses

  // ── Blockchain ────────────────────────────────────────────────────────────
  PRIVATE_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'PRIVATE_KEY must be 64 hex characters without 0x prefix')
    .optional(),

  // ── KMS signing (production — private key stays in HSM) ──────────────
  KMS_KEY_ID: z.string().optional(),
  KMS_REGION: z.string().default('us-east-1'),
  PROVIDER_KEY_KMS_KEY_ID: z.string().optional(),
  PROVIDER_KEY_MASTER_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .optional(),

  // ── On-chain payment verification ─────────────────────────────────────────
  // Falls back to PONDER_RPC_URL_2 in credits.routes.ts if unset, but setting
  // this separately is recommended so server and indexer use independent RPCs.
  RPC_URL: z.string().url('RPC_URL must be a valid URL').optional(),
  // Ethereum mainnet RPC — used for chainId 1 (swaps/trading, tx verification).
  RPC_URL_MAINNET: z.string().url('RPC_URL_MAINNET must be a valid URL').optional(),
  LOAR_TOKEN_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'LOAR_TOKEN_ADDRESS must be a valid Ethereum address')
    .optional(),
  TREASURY_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'TREASURY_ADDRESS must be a valid Ethereum address')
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

  // ── Stripe (optional — enables card payments) ────────────────────────────
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),

  // ── Platform config ───────────────────────────────────────────────────────
  // Credit spend limits per UTC day (services/credits/funds.ts, docs/credits.md)
  CREDITS_DAILY_NEW_BUYER_CAP: z.string().optional(),
  CREDITS_DAILY_USER_CAP: z.string().optional(),
  CREDITS_DAILY_PLATFORM_CAP: z.string().optional(),
  CREDITS_DAILY_FREE_CAP: z.string().optional(),

  // ── Uniswap Trading API (swap-to-buy-credits, agent-to-agent swaps) ──────
  // Developer Platform key (x-api-key). https://developers.uniswap.org
  UNISWAP_API_KEY: z.string().optional(),
  // Optional base override (defaults to the public gateway in the adapter).
  UNISWAP_TRADING_API_BASE: z
    .string()
    .url('UNISWAP_TRADING_API_BASE must be a valid URL')
    .optional(),
  // Optional absolute per-swap input cap in wei (bounds custodial blast radius).
  UNISWAP_MAX_SWAP_WEI: z.string().regex(/^\d+$/).optional(),
  // Optional extra Universal Router allowlist: "chainId:0xrouter,chainId:0xrouter".
  UNISWAP_EXTRA_ROUTERS: z.string().optional(),

  // ── ENS (identity layer for users + AI agents) ──────────────────────────
  // (Mainnet RPC for ENS resolution is RPC_URL_MAINNET, defined above.)
  // Parent name for offchain agent subnames (e.g. agents.loar.eth).
  ENS_AGENT_PARENT: z.string().optional(),
  // Public base URL used when composing agent MCP endpoints in ENS records.
  PUBLIC_BASE_URL: z.string().url('PUBLIC_BASE_URL must be a valid URL').optional(),

  // ── Arc (Circle USDC L1) + x402 agent payments ──────────────────────────
  ARC_RPC_URL: z.string().url('ARC_RPC_URL must be a valid URL').optional(),
  // Recipient + price for the x402 paid-call demo.
  X402_PAY_TO: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'X402_PAY_TO must be a valid address')
    .optional(),
  X402_PRICE_USDC: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .optional(),

  // ── Google Cloud BigQuery (ERC-8004 agent reputation) ───────────────────
  GCP_PROJECT_ID: z.string().optional(),
  GCP_SERVICE_ACCOUNT_JSON: z.string().optional(),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  ERC8004_IDENTITY_REGISTRY: z.string().optional(),
  ERC8004_REPUTATION_REGISTRY: z.string().optional(),
  ERC8004_VALIDATION_REGISTRY: z.string().optional(),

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
  TRIPO_API_KEY: z.string().optional(),
  DEEPGRAM_API_KEY: z.string().optional(),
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
  VLM_EXTRACT_PER_USER_PER_HOUR: z.string().default('10'),
  VLM_USER_MONTHLY_USD: z.string().default('5'),
  VLM_CROSS_MODEL: z.enum(['true', 'false']).optional(),
  VLM_CONTINUOUS_FILM: z.enum(['true', 'false']).optional(),
  VLM_AUTOPLAY_MAX_PER_DAY: z.string().default('10'),
  VLM_AUTOPLAY_BUDGET_USD: z.string().default('20'),
  VLM_AUTOPLAY_REQUIRE_VOTE: z.enum(['true', 'false']).optional(),
  CANON_BLOCK_ON_HIGH: z.enum(['true', 'false']).optional(),

  // ── Unstoppable Domains (reverse-resolve wallet → domain in UI) ──────────
  UNSTOPPABLE_DOMAINS_API_KEY: z.string().optional(),

  // ── Storage — Pinata ──────────────────────────────────────────────────────
  PINATA_JWT: z.string().optional(),
  PINATA_GATEWAY_URL: z.string().url('PINATA_GATEWAY_URL must be a valid URL').optional(),

  // ── Storage — Lighthouse ──────────────────────────────────────────────────
  LIGHTHOUSE_API_KEY: z.string().optional(),

  // ── Indexer RPC (fallback) ─────────────────────────────────────────────────
  /** Used as fallback when RPC_URL is unset. Shared with the Ponder indexer. */
  PONDER_RPC_URL_2: z.string().url('PONDER_RPC_URL_2 must be a valid URL').optional(),

  // ── Storage — priority ────────────────────────────────────────────────────
  STORAGE_PROVIDER_PRIORITY: z
    .string()
    .optional()
    .transform((v) => v ?? 'pinata,lighthouse,firebase')
    .refine((v) => v.split(',').every((p) => VALID_STORAGE_PROVIDERS.includes(p.trim() as never)), {
      message: `STORAGE_PROVIDER_PRIORITY must be a comma-separated list of: ${VALID_STORAGE_PROVIDERS.join(', ')}`,
    }),

  // ── Contract addresses (used by various routers) ────────────────────────
  PLATFORM_TREASURY_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'PLATFORM_TREASURY_ADDRESS must be a valid Ethereum address')
    .optional(),
  SPLIT_ROUTER_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'SPLIT_ROUTER_ADDRESS must be a valid Ethereum address')
    .optional(),
  LAUNCHPAD_STAKING_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'LAUNCHPAD_STAKING_ADDRESS must be a valid Ethereum address')
    .optional(),

  // ── Auth domains ────────────────────────────────────────────────────────
  SIWE_ALLOWED_DOMAINS: z.string().optional(),

  // ── Solana ──────────────────────────────────────────────────────────────
  // All optional: EVM-only deployments boot unaffected. The Solana routes
  // 503 fail-fast at request time when their required vars are absent.
  /** Active Solana cluster. Drives which mint/tree/programs the server uses. */
  SOLANA_CLUSTER: z.enum(['devnet', 'mainnet-beta', 'testnet']).default('devnet'),
  /** RPC endpoint for the active cluster. Helius/Triton paid tier in production. */
  SOLANA_RPC_URL: z.string().url('SOLANA_RPC_URL must be a valid URL').optional(),
  SOLANA_RPC_URL_DEVNET: z.string().url('SOLANA_RPC_URL_DEVNET must be a valid URL').optional(),
  SOLANA_RPC_URL_MAINNET: z.string().url('SOLANA_RPC_URL_MAINNET must be a valid URL').optional(),
  /** Helius API key (bare) for DAS API calls + webhook management. */
  HELIUS_API_KEY: z.string().optional(),
  /** HMAC secret for verifying incoming Helius webhook deliveries. */
  HELIUS_WEBHOOK_SECRET: z.string().optional(),
  /** Comma-separated SIWS-allowed clusters. Default: devnet,mainnet-beta */
  SIWS_ALLOWED_CLUSTERS: z.string().optional(),

  // Solana program IDs (base58, populated after `anchor deploy`)
  UNIVERSE_PROGRAM_ID: z.string().optional(),
  EPISODE_PROGRAM_ID: z.string().optional(),
  PAYMENT_PROGRAM_ID: z.string().optional(),

  // $LOAR SPL mint per cluster
  LOAR_MINT_DEVNET: z.string().optional(),
  LOAR_MINT_MAINNET: z.string().optional(),

  // Bubblegum merkle trees per cluster
  BUBBLEGUM_TREE_DEVNET: z.string().optional(),
  BUBBLEGUM_TREE_MAINNET: z.string().optional(),

  // Solana Pay
  SOLANA_PAY_RECIPIENT: z.string().optional(),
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

    if (!env.LOAR_TOKEN_ADDRESS) {
      prodErrors.push(
        'LOAR_TOKEN_ADDRESS is required in production for on-chain payment verification'
      );
    }

    if (!env.TREASURY_ADDRESS) {
      prodErrors.push(
        'TREASURY_ADDRESS is required in production for on-chain payment verification'
      );
    }

    if (!env.RPC_URL) {
      prodErrors.push(
        'RPC_URL is required in production (fallback to PONDER_RPC_URL_2 is not reliable for payment verification)'
      );
    }

    // RPC_URL covers Sepolia; set RPC_URL_MAINNET to enable mainnet reads.

    // Solana — only required when Circle DCW is configured (i.e. Solana flows
    // are reachable). If Circle isn't set up either, the Solana routes 503
    // fail-fast at request time and don't need the RPC.
    if (process.env.CIRCLE_API_KEY && !env.SOLANA_RPC_URL) {
      prodErrors.push(
        'SOLANA_RPC_URL is required in production when CIRCLE_API_KEY is set ' +
          '(Alchemy/Helius/Triton — the public Solana RPC is throttled and unusable in prod)'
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
      const ETH_RE = /^0x[0-9a-fA-F]{40}$/;
      const candidates = [...(env.ADMIN_ADDRESSES ?? '').split(','), env.ADMIN_WALLET ?? '']
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && ETH_RE.test(s));
      if (candidates.length === 0) {
        prodErrors.push(
          'ADMIN_ADDRESSES/ADMIN_WALLET are set but contain no valid 0x-prefixed Ethereum addresses'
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

    // SRV-5: RPC URLs are validated as URLs above, but reject whitespace-only
    // values that would stringify to an empty viem transport.
    for (const [name, value] of [
      ['RPC_URL', env.RPC_URL],
      ['RPC_URL_MAINNET', env.RPC_URL_MAINNET],
    ] as const) {
      if (value !== undefined && value.trim() === '') {
        prodErrors.push(`${name} is set but empty — remove the variable or provide a real URL`);
      }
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

    if (!env.KMS_KEY_ID && env.PRIVATE_KEY) {
      console.warn(
        '⚠️  PRIVATE_KEY is set in production without KMS_KEY_ID — consider migrating to AWS KMS for HSM-backed signing'
      );
    }

    if (!env.KMS_KEY_ID && !env.PRIVATE_KEY) {
      prodErrors.push(
        'Either KMS_KEY_ID (recommended) or PRIVATE_KEY must be set for on-chain signing'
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
