/**
 * Solana bridge-recipient validation.
 *
 * EVM→Solana transfers lock the user's $LOAR in the EVM vault first and mint
 * on Solana afterwards, to the recipient's Token-2022 ATA. The route used to
 * check the recipient with a base58 regex only, so a string that is not a
 * 32-byte key, or a key that is off the Ed25519 curve (a PDA), passed. The
 * destination mint then threw in `getAssociatedTokenAddressSync(..., false)`
 * with the funds already in the vault, recoverable only by an operator.
 *
 * This decodes the address and requires:
 *   - valid base58 that decodes to exactly 32 bytes;
 *   - not the all-zero default key (System Program id);
 *   - on the Ed25519 curve, because the mint derives a regular wallet ATA
 *     (allowOwnerOffCurve = false).
 */
import { PublicKey } from '@solana/web3.js';

export type SolanaRecipientCheck =
  | { ok: true; address: string }
  | { ok: false; reason: 'invalid_base58' | 'wrong_length' | 'default_key' | 'off_curve' };

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]+$/;

export function checkSolanaRecipient(input: string): SolanaRecipientCheck {
  const raw = (input ?? '').trim();
  if (!raw || !BASE58_RE.test(raw)) return { ok: false, reason: 'invalid_base58' };
  // 32 bytes encode to at most 44 base58 chars.
  if (raw.length > 44) return { ok: false, reason: 'wrong_length' };
  let pk: PublicKey;
  try {
    pk = new PublicKey(raw);
  } catch {
    // web3.js throws for any decoded length other than 32 bytes.
    return { ok: false, reason: 'wrong_length' };
  }
  const bytes = pk.toBytes();
  if (bytes.length !== 32) return { ok: false, reason: 'wrong_length' };
  // Round-trip must be exact: rejects non-canonical encodings (e.g. extra
  // leading '1's that decode to leading zero bytes).
  if (pk.toBase58() !== raw) return { ok: false, reason: 'wrong_length' };
  if (pk.equals(PublicKey.default)) return { ok: false, reason: 'default_key' };
  if (!PublicKey.isOnCurve(bytes)) return { ok: false, reason: 'off_curve' };
  return { ok: true, address: pk.toBase58() };
}

const MESSAGES: Record<Exclude<SolanaRecipientCheck, { ok: true }>['reason'], string> = {
  invalid_base58: 'recipient must be a Solana base58 address when to=Solana',
  wrong_length: 'recipient must decode to a 32-byte Solana public key',
  default_key: 'recipient cannot be the all-zero (System Program) address',
  off_curve:
    'recipient must be a wallet address (on-curve Ed25519 key); program-derived addresses cannot receive bridged $LOAR',
};

export function solanaRecipientError(
  reason: Exclude<SolanaRecipientCheck, { ok: true }>['reason']
): string {
  return MESSAGES[reason];
}

/** Throws with a user-facing message unless `input` is a valid wallet recipient. */
export function assertSolanaRecipient(input: string): string {
  const check = checkSolanaRecipient(input);
  if (!check.ok) throw new InvalidSolanaRecipientError(solanaRecipientError(check.reason));
  return check.address;
}

export class InvalidSolanaRecipientError extends Error {
  code = 'INVALID_RECIPIENT' as const;
}
