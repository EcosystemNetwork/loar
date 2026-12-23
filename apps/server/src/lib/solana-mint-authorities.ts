/**
 * $LOAR Token-2022 authority audit.
 *
 * The base mint has two authorities (mint, freeze), but Token-2022 extensions
 * carry their own: PausableConfig.authority can pause every transfer,
 * MetadataPointer.authority can repoint the metadata account, and the embedded
 * TokenMetadata.updateAuthority can rewrite name/symbol/uri. Transferring only
 * mint + freeze to the multisig leaves those on the deployer EOA.
 *
 * Used by `scripts/solana/check-loar-mint.ts`, the mainnet runbook dry-run,
 * and `scripts/solana/transfer-loar-mint-authorities.ts`.
 */
import type { Connection, PublicKey } from '@solana/web3.js';
import {
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  getExtensionTypes,
  getMetadataPointerState,
  getMint,
  getPausableConfig,
  getTokenMetadata,
  type Mint,
} from '@solana/spl-token';

export type AuthorityName =
  | 'mintAuthority'
  | 'freezeAuthority'
  | 'pausableConfig.authority'
  | 'metadataPointer.authority'
  | 'tokenMetadata.updateAuthority';

export interface AuthorityEntry {
  name: AuthorityName;
  /** base58, or null when revoked / unset. */
  authority: string | null;
  /** False when the extension is not on the mint (nothing to secure). */
  present: boolean;
}

/** The default Pubkey (all zeros) is how Token-2022 encodes "no authority"
 *  inside extensions (OptionalNonZeroPubkey). */
const ZERO = '11111111111111111111111111111111';

function norm(pk: PublicKey | null | undefined): string | null {
  if (!pk) return null;
  const s = pk.toBase58();
  return s === ZERO ? null : s;
}

/** Read every authority from an already-fetched mint (no RPC for most). */
export async function readMintAuthorities(
  conn: Connection,
  mintAddress: PublicKey,
  mint?: Mint
): Promise<{ mint: Mint; entries: AuthorityEntry[] }> {
  const m = mint ?? (await getMint(conn, mintAddress, 'confirmed', TOKEN_2022_PROGRAM_ID));
  const exts = new Set(getExtensionTypes(m.tlvData));
  const entries: AuthorityEntry[] = [
    { name: 'mintAuthority', authority: norm(m.mintAuthority), present: true },
    { name: 'freezeAuthority', authority: norm(m.freezeAuthority), present: true },
  ];

  const pausable = exts.has(ExtensionType.PausableConfig) ? getPausableConfig(m) : null;
  entries.push({
    name: 'pausableConfig.authority',
    authority: norm(pausable?.authority),
    present: !!pausable,
  });

  const pointer = exts.has(ExtensionType.MetadataPointer) ? getMetadataPointerState(m) : null;
  entries.push({
    name: 'metadataPointer.authority',
    authority: norm(pointer?.authority),
    present: !!pointer,
  });

  let updateAuthority: PublicKey | null | undefined = null;
  let hasMetadata = false;
  if (exts.has(ExtensionType.TokenMetadata)) {
    const md = await getTokenMetadata(conn, mintAddress, 'confirmed', TOKEN_2022_PROGRAM_ID);
    hasMetadata = !!md;
    updateAuthority = md?.updateAuthority;
  }
  entries.push({
    name: 'tokenMetadata.updateAuthority',
    authority: norm(updateAuthority ?? null),
    present: hasMetadata,
  });

  return { mint: m, entries };
}

export type Verdict = 'ok' | 'fail' | 'warn';

export interface AuthorityFinding {
  name: AuthorityName;
  authority: string | null;
  verdict: Verdict;
  reason: string;
}

export interface AuthorityPolicy {
  /** The deployer EOA. Any authority still held by it fails. */
  deployer?: string;
  /** Squads vault (or other multisig). When set, a live authority must equal it. */
  expected?: string;
  /** Mainnet: unexpected authorities fail instead of warn. */
  strict: boolean;
}

/**
 * Policy:
 * - freezeAuthority must be null (LOAR has no use for frozen balances).
 * - Every other live authority must not be the deployer, and must equal the
 *   multisig when one is given. Revoked (null) always passes.
 * - Extensions that aren't on the mint pass.
 */
export function evaluateAuthorities(
  entries: AuthorityEntry[],
  policy: AuthorityPolicy
): AuthorityFinding[] {
  const miss: Verdict = policy.strict ? 'fail' : 'warn';
  return entries.map((e): AuthorityFinding => {
    if (!e.present) {
      return { ...e, verdict: 'ok', reason: 'extension not on mint' };
    }
    if (e.authority === null) {
      return { ...e, verdict: 'ok', reason: 'revoked' };
    }
    if (e.name === 'freezeAuthority') {
      return { ...e, verdict: miss, reason: 'freeze authority must be null' };
    }
    if (policy.deployer && e.authority === policy.deployer) {
      return { ...e, verdict: miss, reason: 'still held by the deployer EOA' };
    }
    if (policy.expected && e.authority !== policy.expected) {
      return { ...e, verdict: miss, reason: `expected multisig ${policy.expected}` };
    }
    return {
      ...e,
      verdict: 'ok',
      reason: policy.expected ? 'held by multisig' : 'not the deployer',
    };
  });
}

/** Remediation command / script per authority. */
export function remediation(name: AuthorityName, mint: string, target: string): string {
  const pid = TOKEN_2022_PROGRAM_ID.toBase58();
  switch (name) {
    case 'mintAuthority':
      return `spl-token --program-id ${pid} authorize ${mint} mint ${target}`;
    case 'freezeAuthority':
      return `spl-token --program-id ${pid} authorize ${mint} freeze --disable`;
    case 'pausableConfig.authority':
    case 'metadataPointer.authority':
    case 'tokenMetadata.updateAuthority':
      return `pnpm tsx apps/server/scripts/solana/transfer-loar-mint-authorities.ts ${mint} ${target} --execute`;
  }
}
