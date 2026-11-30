/**
 * Deploy "Greenwood Outlaws" universe + $OUTLAW token — full end-to-end.
 *
 * Flow:
 *   1. Generate cover image via Google Imagen 4
 *   2. Upload image via server /api/upload
 *   3. Create universe + deploy token on-chain (atomic tx)
 *   4. Register universe in Firestore via tRPC (SIWE auth)
 *
 * Usage: pnpm tsx scripts/create-greenwood-universe.ts
 *
 * Required env: PRIVATE_KEY, GOOGLE_API_KEY
 * Optional env: RPC_URL, VITE_SERVER_URL
 */
import dotenv from 'dotenv';
import path from 'path';
import { readFileSync } from 'fs';
import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  decodeEventLog,
  encodeAbiParameters,
  getAddress,
} from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

// ── ABI ───────────────────────────────────────────────────────────────────────
const artifact = JSON.parse(
  readFileSync(
    path.resolve(process.cwd(), 'apps/contracts/out/UniverseManager.sol/UniverseManager.json'),
    'utf-8'
  )
);
const universeManagerAbi = artifact.abi;

// ── Config ────────────────────────────────────────────────────────────────────
const rawKey = process.env.PRIVATE_KEY ?? '';
const PRIVATE_KEY = (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as `0x${string}`;
const RPC_URL = process.env.RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY!;
const SERVER_URL = process.env.VITE_SERVER_URL ?? 'http://localhost:3000';
// The web app the SIWE message claims to come from (must be in SIWE_ALLOWED_DOMAINS).
const APP_URL =
  process.env.APP_URL ??
  (new URL(SERVER_URL).hostname === 'localhost' ? 'http://localhost:5173' : 'https://loar.fun');

// Contract addresses — loaded from deployment manifest
const deployment = JSON.parse(
  readFileSync(path.resolve(process.cwd(), 'deployments/sepolia.json'), 'utf-8')
);
const UNIVERSE_MANAGER = getAddress(deployment.contracts.UniverseManager) as `0x${string}`;
const HOOK = getAddress(deployment.contracts.LoarHookStaticFee) as `0x${string}`;
const LOCKER = getAddress(deployment.contracts.LoarLpLockerMultiple) as `0x${string}`;
const WETH = '0x7b79995e5f793A07Bc00c21412e50Ecae098E7f9' as const; // Sepolia WETH

// ── Universe config ───────────────────────────────────────────────────────────
const UNIVERSE_NAME = 'Greenwood Outlaws';
const TOKEN_SYMBOL = 'OUTLAW';
const UNIVERSE_DESCRIPTION =
  "The kingdom of Aldmere is ruled in the king's absence by Sheriff Morcant Vell, inventor of the Stripping Tithe: whoever cannot pay is taxed down to their smallclothes. Coin, boots, tools, even the shirt off your back go to his counting-house in Thornbury Keep.\n\n" +
  "The stripped do not starve quietly. They walk barefoot into the Greenwood, an ancient forest the Sheriff's men fear to enter, and become outlaws. Led by Wren Ashby, the finest archer in Aldmere, they ambush tax convoys on the Kingsroad, raid the Sheriff's armouries, and give the coin back to the villages.\n\n" +
  'Every outlaw arrives in the Greenwood with nothing but their linen. Every hood, bow, mail shirt and pair of boots they wear afterwards was taken back from the Sheriff.';

const COVER_PROMPT = [
  'Stylized medieval adventure key art for "Greenwood Outlaws".',
  'A band of barefoot outlaws in plain linen smallclothes stand at the edge of an ancient sunlit forest,',
  'looking down a hill at a red-bannered tax convoy rolling along a dirt road toward a stone castle on the horizon.',
  'Giant oak trees, golden afternoon light through leaves, drifting pollen, a hidden hollow oak camp glowing with lanterns.',
  "Hand-painted game concept art style, warm greens and golds against the Sheriff's crimson and iron.",
  'Mood: hopeful, mischievous, the moment before the raid.',
  'Ultra-detailed, wide cinematic composition, no text, no watermarks, no logos.',
].join(' ');

// Pool config
const STARTING_TICK = -230400;
const TICK_SPACING = 200;

// ── Setup ─────────────────────────────────────────────────────────────────────
const account = privateKeyToAccount(PRIVATE_KEY);
const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC_URL) });
const walletClient = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });

function log(step: string, msg: string) {
  console.log(`  [${step}] ${msg}`);
}

// ── Step 1: Generate cover image via Google Imagen 4 ─────────────────────────

async function generateCoverImage(): Promise<Buffer> {
  log('IMAGE', 'Generating cover image via Google Imagen 4...');

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict?key=${GOOGLE_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instances: [{ prompt: COVER_PROMPT }],
        parameters: {
          sampleCount: 1,
          aspectRatio: '16:9',
          personGeneration: 'allow_adult',
        },
      }),
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Imagen 4 failed: ${res.status} ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    predictions?: Array<{ bytesBase64Encoded: string; mimeType: string }>;
  };

  if (!data.predictions?.length) {
    throw new Error('No images returned from Imagen 4');
  }

  const buffer = Buffer.from(data.predictions[0].bytesBase64Encoded, 'base64');
  log('IMAGE', `Generated: ${(buffer.length / 1024).toFixed(0)} KB`);
  return buffer;
}

// ── Step 2: Upload image via server /api/upload ──────────────────────────────

async function uploadImage(imageBuffer: Buffer, jwt: string): Promise<string> {
  log('UPLOAD', 'Uploading to server via /api/upload...');

  const form = new FormData();
  form.append('file', new Blob([imageBuffer], { type: 'image/png' }), 'greenwood-cover.png');

  const res = await fetch(`${SERVER_URL}/api/upload`, {
    method: 'POST',
    headers: { Cookie: `siwe-session=${jwt}` },
    body: form,
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Upload failed: ${res.status} ${text.slice(0, 200)}`);
  }

  const data = (await res.json()) as any;
  const url = data.manifest?.uploads?.[0]?.url || data.url || data.publicUrl;
  if (!url) throw new Error('No URL in upload response');
  log('UPLOAD', `URL: ${url}`);
  return url;
}

// ── Step 3: Deploy universe + token on-chain ──────────────────────────────────

interface DeployResult {
  txHash: `0x${string}`;
  universeAddress: string;
  tokenAddress: string;
  governorAddress: string;
  universeId: bigint | null;
}

async function deployOnChain(imageUrl: string): Promise<DeployResult> {
  log('CHAIN', `Contract: ${UNIVERSE_MANAGER}`);

  const balance = await publicClient.getBalance({ address: account.address });
  log('CHAIN', `Balance: ${formatEther(balance)} ETH`);

  const mintFee = (await publicClient.readContract({
    address: UNIVERSE_MANAGER,
    abi: universeManagerAbi,
    functionName: 'mintFee',
  })) as bigint;
  log('CHAIN', `Mint fee: ${formatEther(mintFee)} ETH`);

  if (balance < mintFee + 5000000000000000n) {
    throw new Error(`Need at least ${formatEther(mintFee + 5000000000000000n)} ETH`);
  }

  const poolData = encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'loarFee', type: 'uint24' },
          { name: 'pairedFee', type: 'uint24' },
        ],
      },
    ],
    [{ loarFee: 3000, pairedFee: 3000 }]
  );

  const deploymentConfig = {
    tokenConfig: {
      tokenAdmin: account.address,
      name: UNIVERSE_NAME,
      symbol: TOKEN_SYMBOL,
      imageURL: imageUrl,
      metadata: `Governance token for ${UNIVERSE_NAME}`,
      context: UNIVERSE_DESCRIPTION,
    },
    poolConfig: {
      hook: HOOK,
      pairedToken: WETH,
      tickIfToken0IsLoar: STARTING_TICK,
      tickSpacing: TICK_SPACING,
      poolData,
    },
    lockerConfig: {
      locker: LOCKER,
      rewardAdmins: [account.address],
      rewardRecipients: [account.address],
      rewardBps: [10000],
      tickLower: [STARTING_TICK],
      tickUpper: [0],
      positionBps: [10000],
      lockerData: '0x' as `0x${string}`,
    },
    allocationConfig: { curveBps: 8000, creatorBps: 1000, treasuryBps: 500, communityBps: 500 },
  };

  let txHash: `0x${string}`;
  let universeAddress: string | undefined;
  let tokenAddress: string | undefined;
  let governorAddress: string | undefined;
  let universeId: bigint | null = null;

  try {
    log('CHAIN', 'Simulating atomic createUniverseWithToken...');
    await publicClient.simulateContract({
      account,
      address: UNIVERSE_MANAGER,
      abi: universeManagerAbi,
      functionName: 'createUniverseWithToken',
      args: [
        UNIVERSE_NAME,
        imageUrl,
        UNIVERSE_DESCRIPTION,
        0,
        0,
        account.address,
        deploymentConfig,
      ],
      value: mintFee,
    });
    log('CHAIN', 'Simulation passed — sending atomic tx...');

    txHash = await walletClient.writeContract({
      address: UNIVERSE_MANAGER,
      abi: universeManagerAbi,
      functionName: 'createUniverseWithToken',
      args: [
        UNIVERSE_NAME,
        imageUrl,
        UNIVERSE_DESCRIPTION,
        0,
        0,
        account.address,
        deploymentConfig,
      ],
      value: mintFee,
    });
  } catch {
    log('CHAIN', 'Atomic call reverted — using two-step flow');

    log('CHAIN', 'Step 1/2: Creating universe...');
    const h1 = await walletClient.writeContract({
      address: UNIVERSE_MANAGER,
      abi: universeManagerAbi,
      functionName: 'createUniverse',
      args: [UNIVERSE_NAME, imageUrl, UNIVERSE_DESCRIPTION, 0, 0, account.address],
      value: mintFee,
    });
    const r1 = await publicClient.waitForTransactionReceipt({ hash: h1, timeout: 120_000 });
    if (r1.status !== 'success') throw new Error('createUniverse reverted');

    for (const logEntry of r1.logs) {
      try {
        const d = decodeEventLog({
          abi: universeManagerAbi,
          data: logEntry.data,
          topics: logEntry.topics,
        });
        if (d.eventName === 'UniverseCreated') universeAddress = (d.args as any).universe;
        if (d.eventName === 'UniverseLpSeed') universeId = (d.args as any).universeId;
      } catch {}
    }
    log('CHAIN', `Universe created: ${universeAddress} (ID: ${universeId})`);

    if (universeId === null) {
      const { parseAbiItem } = await import('viem');
      const logs = await publicClient.getLogs({
        address: UNIVERSE_MANAGER,
        event: parseAbiItem('event UniverseCreated(address universe, address creator)'),
        fromBlock: BigInt(deployment.startBlock),
        toBlock: 'latest',
      });
      universeId = BigInt(logs.length - 1);
    }

    log('CHAIN', 'Step 2/2: Deploying token...');
    await publicClient.simulateContract({
      account,
      address: UNIVERSE_MANAGER,
      abi: universeManagerAbi,
      functionName: 'deployUniverseToken',
      args: [deploymentConfig, universeId],
    });

    txHash = await walletClient.writeContract({
      address: UNIVERSE_MANAGER,
      abi: universeManagerAbi,
      functionName: 'deployUniverseToken',
      args: [deploymentConfig, universeId],
    });
  }

  log('CHAIN', `TX: ${txHash}`);
  const receipt = await publicClient.waitForTransactionReceipt({
    hash: txHash,
    confirmations: 1,
    timeout: 120_000,
  });
  if (receipt.status !== 'success') throw new Error(`Transaction reverted!`);
  log('CHAIN', `Confirmed in block ${receipt.blockNumber}`);

  for (const logEntry of receipt.logs) {
    try {
      const decoded = decodeEventLog({
        abi: universeManagerAbi,
        data: logEntry.data,
        topics: logEntry.topics,
      });
      if (decoded.eventName === 'UniverseCreated') universeAddress = (decoded.args as any).universe;
      if (decoded.eventName === 'UniverseLpSeed') universeId = (decoded.args as any).universeId;
      if (decoded.eventName === 'TokenCreated') {
        tokenAddress = (decoded.args as any).tokenAddress;
        governorAddress = (decoded.args as any).governor;
      }
    } catch {}
  }

  if (!universeAddress || !tokenAddress || !governorAddress) {
    throw new Error('Missing events — universe or token deployment failed');
  }

  return { txHash, universeAddress, tokenAddress, governorAddress, universeId };
}

// ── Step 4: Register in Firestore via SIWE + tRPC ─────────────────────────────

function buildSiweMessage(params: { address: string; nonce: string; chainId: number }): string {
  const domain = new URL(APP_URL).host;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 2 * 60 * 1000);
  return [
    `${domain} wants you to sign in with your Ethereum account:`,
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

async function authenticateSiwe(): Promise<string> {
  log('AUTH', 'Authenticating via SIWE...');

  const nonceRes = await fetch(`${SERVER_URL}/auth/nonce`);
  if (!nonceRes.ok) throw new Error(`Nonce fetch failed: ${nonceRes.status}`);
  const { nonce } = (await nonceRes.json()) as { nonce: string };

  const siweMessage = buildSiweMessage({
    address: getAddress(account.address),
    nonce,
    chainId: sepolia.id,
  });
  const signature = await account.signMessage({ message: siweMessage });

  const verifyRes = await fetch(`${SERVER_URL}/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: APP_URL },
    body: JSON.stringify({ message: siweMessage, signature }),
  });

  if (!verifyRes.ok) throw new Error(`Auth verify failed: ${await verifyRes.text()}`);

  const setCookie = verifyRes.headers.get('set-cookie') ?? '';
  const jwtMatch = setCookie.match(/siwe-session=([^;]+)/);
  if (!jwtMatch) throw new Error('No session token in verify response');

  log('AUTH', `Authenticated as ${account.address}`);
  return jwtMatch[1];
}

async function registerInFirestore(
  deploy: DeployResult,
  imageUrl: string,
  jwt: string
): Promise<void> {
  // Get universe creation nonce
  const createNonceRes = await fetch(
    `${SERVER_URL}/trpc/universes.getNonce?batch=1&input=${encodeURIComponent(JSON.stringify({ '0': null }))}`,
    { headers: { Authorization: `Bearer ${jwt}` } }
  );
  const createNonceData = (await createNonceRes.json()) as any[];
  const createNonce = createNonceData[0]?.result?.data?.nonce;
  if (!createNonce) throw new Error('Failed to get creation nonce');

  const ts = Math.floor(Date.now() / 1000);
  const createMsg = `Create universe as ${account.address} at ${ts} nonce:${createNonce}`;
  const createSig = await account.signMessage({ message: createMsg });

  log('REGISTER', 'Registering universe in Firestore...');
  const createRes = await fetch(`${SERVER_URL}/trpc/universes.create?batch=1`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({
      '0': {
        address: deploy.universeAddress,
        creator: account.address,
        name: UNIVERSE_NAME,
        tokenAddress: deploy.tokenAddress,
        governanceAddress: deploy.governorAddress,
        imageUrl,
        description: UNIVERSE_DESCRIPTION,
        onChainUniverseId: deploy.universeId?.toString(),
        mintTxHash: deploy.txHash,
        signature: createSig,
        message: createMsg,
        nonce: createNonce,
      },
    }),
  });

  const createData = (await createRes.json()) as any[];
  if (createData[0]?.error) {
    throw new Error(`Firestore registration failed: ${JSON.stringify(createData[0].error)}`);
  }

  const result = createData[0]?.result?.data;
  log('REGISTER', `Firestore ID: ${result?.data?.id ?? 'unknown'}`);
  log('REGISTER', `Credits awarded: ${result?.mintCreditsAwarded ?? 0}`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n' + '='.repeat(60));
  console.log('  LOAR — Greenwood Outlaws Universe + $OUTLAW Token Deployment');
  console.log('='.repeat(60));
  console.log(`  Deployer: ${account.address}`);
  console.log(`  Chain:    Sepolia (${sepolia.id})`);
  console.log(`  Server:   ${SERVER_URL}\n`);

  if (!GOOGLE_API_KEY) throw new Error('GOOGLE_API_KEY not set');

  // Step 1: Authenticate
  const jwt = await authenticateSiwe();

  // Step 2: Generate cover image
  const imageBuffer = await generateCoverImage();

  // Step 3: Upload via server
  const imageUrl = await uploadImage(imageBuffer, jwt);

  // Step 4: Deploy on-chain
  const deploy = await deployOnChain(imageUrl);

  // Step 5: Register in Firestore
  try {
    await registerInFirestore(deploy, imageUrl, jwt);
  } catch (err: any) {
    log('REGISTER', `WARNING: Firestore registration failed: ${err.message}`);
    log('REGISTER', 'Universe is live on-chain but may not appear in the app until registered.');
  }

  console.log('\n' + '='.repeat(60));
  console.log('  COMPLETE');
  console.log('='.repeat(60));
  console.log(`
  Universe : ${UNIVERSE_NAME}
  Address  : ${deploy.universeAddress}
  Token    : $${TOKEN_SYMBOL} @ ${deploy.tokenAddress}
  Governor : ${deploy.governorAddress}
  Image    : ${imageUrl}
  TX       : https://sepolia.etherscan.io/tx/${deploy.txHash}

  Launchpad: /tokens
  Universe:  /universe/${deploy.universeAddress}
`);
}

main().catch((err) => {
  console.error('\nFAILED:', err.message ?? err);
  if (err.cause) console.error('Cause:', (err.cause as any)?.message);
  process.exit(1);
});
