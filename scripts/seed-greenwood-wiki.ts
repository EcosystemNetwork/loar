/**
 * Greenwood Outlaws — seed the wiki and the prototype NFT characters.
 *
 * Creates, in an existing universe (see scripts/create-greenwood-universe.ts):
 *   - world entities: places, factions and the named lore characters (full costume)
 *   - 8 SAMPLE outlaws: the NFT base look. Linen smallclothes only, barefoot,
 *     A-pose, one per body type and sex (docs/universes/greenwood/BIBLE.md §5)
 *
 * Re-runnable: entities that already exist (same name) are reused — any without art get it
 * drawn and saved; samples that already have a puppet job are not re-puppeted.
 *
 * Off-chain flow: scripts/create-greenwood-offchain.ts writes the universe + entities
 * to Firestore first; this script then draws art and runs Tripo on them.
 *
 * Usage:
 *   GREENWOOD_UNIVERSE=0x… pnpm tsx scripts/seed-greenwood-wiki.ts [--only=world|samples] [--puppet]
 *
 *   --kind=person only world entities of this kind (with --only=world)
 *   --setup-keys  save GOOGLE_API_KEY / TRIPO_API_KEY from .env as the operator's BYOK keys
 *   --cover       draw universe hero art and print the command that sets it
 *   --puppet  also start a Tripo character-puppet job (T-pose → turnaround → mesh →
 *             biped rig → default clips) for every sample. Needs a Tripo key on the
 *             account; uses paid Tripo credits.
 *
 * Required env: PRIVATE_KEY (universe owner), GREENWOOD_UNIVERSE
 * Optional env: VITE_SERVER_URL (default http://localhost:3000)
 */
import dotenv from 'dotenv';
import path from 'path';
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { getAddress } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';

const rawKey = process.env.PRIVATE_KEY ?? '';
const PRIVATE_KEY = (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as `0x${string}`;
const SERVER_URL = process.env.VITE_SERVER_URL ?? 'http://localhost:3000';
// The web app the SIWE message claims to come from (must be in SIWE_ALLOWED_DOMAINS).
const APP_URL =
  process.env.APP_URL ??
  (new URL(SERVER_URL).hostname === 'localhost' ? 'http://localhost:5173' : 'https://loar.fun');
const UNIVERSE_ADDR = process.env.GREENWOOD_UNIVERSE ?? '';
const account = privateKeyToAccount(PRIVATE_KEY);

const args = process.argv.slice(2);
const ONLY = args.find((a) => a.startsWith('--only='))?.split('=')[1] as
  | 'world'
  | 'samples'
  | undefined;
const KIND = args.find((a) => a.startsWith('--kind='))?.split('=')[1];
const PUPPET = args.includes('--puppet');
const SETUP_KEYS = args.includes('--setup-keys');
const COVER = args.includes('--cover');
const NANO_BANANA_MODEL = process.env.NANO_BANANA_MODEL ?? 'nano-banana-pro-google';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

import { WORLD, SAMPLES, sampleSeed, type Seed } from './lib/greenwood-canon';

// ── Auth + tRPC helpers ───────────────────────────────────────────────
function log(step: string, msg: string) {
  console.log(`[${step}] ${msg}`);
}

function buildSiweMessage(params: { address: string; nonce: string; chainId: number }): string {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000);
  return [
    `${new URL(APP_URL).host} wants you to sign in with your Ethereum account:`,
    params.address,
    '',
    'Sign in to LOAR',
    '',
    `URI: ${APP_URL}`,
    `Version: 1`,
    `Chain ID: ${params.chainId}`,
    `Nonce: ${params.nonce}`,
    `Issued At: ${now.toISOString()}`,
    `Expiration Time: ${expiresAt.toISOString()}`,
  ].join('\n');
}

async function getAuthToken(): Promise<string> {
  const nonceRes = await fetch(`${SERVER_URL}/auth/nonce`);
  const { nonce } = (await nonceRes.json()) as { nonce: string };
  const message = buildSiweMessage({
    address: getAddress(account.address),
    nonce,
    chainId: sepolia.id,
  });
  const signature = await account.signMessage({ message });
  const verifyRes = await fetch(`${SERVER_URL}/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: APP_URL },
    body: JSON.stringify({ message, signature }),
  });
  const setCookie = verifyRes.headers.get('set-cookie') ?? '';
  const match = setCookie.match(/siwe-session=([^;]+)/);
  if (!match) throw new Error('No session cookie');
  return match[1];
}

async function tRPCMutate<T>(procedure: string, input: unknown, token: string): Promise<T> {
  const res = await fetch(`${SERVER_URL}/trpc/${procedure}?batch=1`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ '0': input }),
  });
  const json = (await res.json()) as any[];
  if (json[0]?.error)
    throw new Error(`tRPC ${procedure}: ${JSON.stringify(json[0].error).slice(0, 400)}`);
  return json[0]?.result?.data;
}

async function tRPCQuery<T>(procedure: string, input: unknown, token: string): Promise<T> {
  const qs = encodeURIComponent(JSON.stringify({ '0': input }));
  const res = await fetch(`${SERVER_URL}/trpc/${procedure}?batch=1&input=${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as any[];
  if (json[0]?.error)
    throw new Error(`tRPC ${procedure}: ${JSON.stringify(json[0].error).slice(0, 400)}`);
  return json[0]?.result?.data;
}

async function existingEntities(
  token: string
): Promise<Map<string, { id: string; imageUrl?: string; rigged: boolean }>> {
  const out = new Map<string, { id: string; imageUrl?: string; rigged: boolean }>();
  let cursor: string | undefined;
  do {
    const page = await tRPCQuery<{ entities: any[]; nextCursor: string | null }>(
      'entities.list',
      { universeAddress: UNIVERSE_ADDR, limit: 200, ...(cursor ? { cursor } : {}) },
      token
    );
    for (const e of page.entities)
      out.set(e.name, {
        id: e.id,
        imageUrl: e.imageUrl ?? undefined,
        rigged: !!(e.metadata?.puppet?.riggedModelUrl || e.metadata?.puppet?.jobId),
      });
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

/** Samples: tall full-body frame for T-pose/turnaround. Places/factions: wide. People: square. */
function sizeFor(seed: Seed): 'portrait_16_9' | 'landscape_16_9' | 'square_hd' {
  if (seed.metadata?.sample) return 'portrait_16_9';
  if (seed.kind === 'place' || seed.kind === 'faction' || seed.kind === 'organization')
    return 'landscape_16_9';
  return 'square_hd';
}

async function generateImage(
  prompt: string,
  imageSize: string,
  label: string,
  token: string
): Promise<string | null> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      log(label, `Generating art (${NANO_BANANA_MODEL}, ${imageSize})...`);
      const img = await tRPCMutate<{ imageUrls?: string[]; modelUsed?: string }>(
        'image.generate',
        {
          prompt,
          task: 'text_to_image',
          imageSize,
          numImages: 1,
          routingMode: 'manual',
          selectedModelId: NANO_BANANA_MODEL,
          allowFallback: true,
          universeId: UNIVERSE_ADDR,
        },
        token
      );
      const url = img?.imageUrls?.[0] ?? null;
      log(label, url ? `Art: ${url.slice(0, 90)}` : 'No image URL returned');
      return url;
    } catch (err: any) {
      const msg = String(err.message ?? err);
      if (/429|rate.?limit/i.test(msg) && attempt < 3) {
        log(label, `Rate limited, retrying in ${4 * attempt}s`);
        await sleep(4000 * attempt);
        continue;
      }
      log(label, `Art failed: ${msg.slice(0, 200)}`);
      return null;
    }
  }
  return null;
}

const generateArt = (seed: Seed, label: string, token: string) =>
  generateImage(seed.imagePrompt, sizeFor(seed), label, token);

/** Save provider keys from .env onto the operator account (BYOK — the server has no fallback). */
async function setupKeys(token: string) {
  for (const [provider, env] of [
    ['google', 'GOOGLE_API_KEY'],
    ['tripo', 'TRIPO_API_KEY'],
  ] as const) {
    const key = process.env[env];
    if (!key) {
      log('KEYS', `${env} not set, skipping ${provider}`);
      continue;
    }
    try {
      await tRPCMutate('providers.upsertKey', { provider, apiKey: key }, token);
      log('KEYS', `${provider} key saved on ${account.address}`);
    } catch (err: any) {
      log('KEYS', `${provider}: ${String(err.message).slice(0, 200)}`);
    }
  }
}

const COVER_PROMPT =
  'Stylized medieval adventure key art for "Greenwood Outlaws". A band of barefoot outlaws in plain linen smallclothes stand at the edge of an ancient sunlit forest, looking down a hill at a red-bannered tax convoy rolling along a dirt road toward a stone castle on the horizon. Giant oak trees, golden afternoon light through leaves, drifting pollen, a hidden hollow-oak camp glowing with lanterns. Hand-painted game concept art, warm greens and golds against crimson and iron. Mood: hopeful, mischievous, the moment before the raid. Wide cinematic composition, no on-image text, no watermark, no logo, no UI.';

// ── Main ──────────────────────────────────────────────────────────────
async function main() {
  if (!/^0x[0-9a-fA-F]{40}$/.test(UNIVERSE_ADDR)) {
    throw new Error(
      'Set GREENWOOD_UNIVERSE to the universe address (run create-greenwood-universe.ts first)'
    );
  }
  console.log('='.repeat(60));
  console.log('  Greenwood Outlaws — seed wiki + genesis samples');
  console.log('='.repeat(60));
  console.log(`  Universe: ${UNIVERSE_ADDR}`);
  console.log(`  Server:   ${SERVER_URL}`);
  console.log(`  Scope:    ${ONLY ?? 'world + samples'}${PUPPET ? ' + Tripo puppets' : ''}\n`);

  const token = await getAuthToken();
  log('AUTH', `Authenticated as ${account.address}`);
  if (SETUP_KEYS) await setupKeys(token);
  if (COVER) {
    const url = await generateImage(COVER_PROMPT, 'landscape_16_9', 'COVER', token);
    if (url)
      console.log(
        `\n  Cover ready. Set it with:\n  pnpm tsx scripts/create-greenwood-offchain.ts --live --commit --cover=${url}\n`
      );
  }
  const existing = await existingEntities(token);
  log('AUTH', `${existing.size} entities already in the universe`);

  const seeds: Seed[] = [
    ...(ONLY === 'samples' ? [] : WORLD.filter((w) => !KIND || w.kind === KIND)),
    ...(ONLY === 'world' ? [] : SAMPLES.map(sampleSeed)),
  ];
  const samples: { name: string; id: string; imageUrl: string | null; rigged?: boolean }[] = [];

  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i];
    const label = `${i + 1}/${seeds.length}`;
    console.log(`\n--- ${seed.name} (${seed.kind}) [${label}] ---`);

    const found = existing.get(seed.name);
    if (found) {
      let imageUrl = found.imageUrl ?? null;
      if (imageUrl) {
        log(label, `Exists with art (${found.id})`);
      } else {
        imageUrl = await generateArt(seed, label, token);
        if (imageUrl) {
          try {
            await tRPCMutate('entities.update', { entityId: found.id, imageUrl }, token);
            log(label, `Art saved on ${found.id}`);
          } catch (err: any) {
            log(label, `Update failed: ${String(err.message).slice(0, 200)}`);
            imageUrl = null;
          }
        }
        await sleep(2000);
      }
      if (seed.metadata?.sample)
        samples.push({ name: seed.name, id: found.id, imageUrl, rigged: found.rigged });
      continue;
    }

    const imageUrl = await generateArt(seed, label, token);
    try {
      const result = await tRPCMutate<{ id: string }>(
        'entities.create',
        {
          name: seed.name,
          description: seed.description,
          kind: seed.kind,
          universeAddress: UNIVERSE_ADDR,
          imageUrl: imageUrl || undefined,
          metadata: seed.metadata,
          monetized: false,
          rightsDeclaration: 'original',
        },
        token
      );
      log(label, `Created: ${result?.id}`);
      if (seed.metadata?.sample) samples.push({ name: seed.name, id: result.id, imageUrl });
    } catch (err: any) {
      log(label, `Create failed: ${err.message?.slice(0, 200)}`);
    }
  }

  if (PUPPET) {
    console.log('\n--- Tripo puppets (T-pose → turnaround → mesh → rig → clips) ---');
    for (const s of samples) {
      if (!s.imageUrl) {
        log('PUPPET', `${s.name}: no art, skipped`);
        continue;
      }
      if (s.rigged) {
        log('PUPPET', `${s.name}: already has a puppet job, skipped`);
        continue;
      }
      try {
        const job = await tRPCMutate<{ jobId?: string; id?: string }>(
          'tripo.characterPuppet',
          { entityId: s.id, rigType: 'biped' },
          token
        );
        log('PUPPET', `${s.name}: job ${job?.jobId ?? job?.id ?? '(started)'}`);
      } catch (err: any) {
        log('PUPPET', `${s.name}: ${err.message?.slice(0, 200)}`);
      }
    }
  }

  console.log('\n' + '='.repeat(60));
  console.log(`  Done. ${samples.length} genesis samples in the universe.`);
  console.log(`  Canvas:  /universe/${UNIVERSE_ADDR}  (Cast strip)`);
  console.log(`  Studio:  /studio/characters?universe=${UNIVERSE_ADDR}`);
  console.log('='.repeat(60));
}

main().catch((err) => {
  console.error('FAILED:', err.message ?? err);
  process.exit(1);
});
