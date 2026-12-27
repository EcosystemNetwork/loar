/**
 * Account IDs.
 *
 * Every account, universe and permission in Firestore is keyed by a
 * `0x` + 40 hex string. These began as wallet addresses. They are now opaque
 * IDs: new accounts get a random one, and no key or wallet stands behind it.
 * The shape (and the mixed-case checksum form older documents were saved with)
 * is kept so existing data still matches.
 */
import { randomBytes } from 'node:crypto';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

const ACCOUNT_ID_RE = /^0x[0-9a-fA-F]{40}$/;

export function isAccountId(value: unknown): value is string {
  return typeof value === 'string' && ACCOUNT_ID_RE.test(value);
}

/** A new random account ID. */
export function newAccountId(): string {
  return `0x${randomBytes(20).toString('hex')}`;
}

/** Mixed-case checksum form (EIP-55). Throws when the value is not an account ID. */
export function checksumAccountId(value: string): `0x${string}` {
  if (!isAccountId(value)) throw new Error('Invalid account ID');
  const lower = value.slice(2).toLowerCase();
  const hash = bytesToHex(keccak_256(utf8ToBytes(lower)));
  let out = '';
  for (let i = 0; i < lower.length; i++) {
    out += parseInt(hash[i]!, 16) >= 8 ? lower[i]!.toUpperCase() : lower[i];
  }
  return `0x${out}`;
}

/** Keccak-256 of a UTF-8 string, as `0x` hex. Used for content fingerprints. */
export function hashText(value: string): `0x${string}` {
  return `0x${bytesToHex(keccak_256(utf8ToBytes(value)))}`;
}
