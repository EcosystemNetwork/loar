/**
 * verifyAttestation must require an explicit trusted signer set. A receipt
 * signed by an untrusted key is rejected even when the Ed25519 signature is
 * internally consistent.
 */
import { generateKeyPairSync, createPublicKey, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import bs58 from 'bs58';
import { verifyAttestation, type SignedAttestation } from '../lib/attestation';

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function keypair() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const privDer = privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer;
  const privBytes = privDer.subarray(16);
  const pubDer = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }) as Buffer;
  return { privateKey, pubKeyB58: bs58.encode(pubDer.subarray(12)), privBytes };
}

function canonicalJson(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return '[' + obj.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(obj as Record<string, unknown>)
    .filter((k) => (obj as Record<string, unknown>)[k] !== undefined)
    .sort();
  return (
    '{' +
    keys
      .map((k) => JSON.stringify(k) + ':' + canonicalJson((obj as Record<string, unknown>)[k]))
      .join(',') +
    '}'
  );
}

function signReceipt(
  keys: ReturnType<typeof keypair>,
  payload: Omit<SignedAttestation, 'signer' | 'sig'>
): SignedAttestation {
  const message = Buffer.from(canonicalJson(payload), 'utf8');
  const sig = sign(null, message, keys.privateKey);
  return { ...payload, signer: keys.pubKeyB58, sig: bs58.encode(sig) };
}

const payload = {
  schema: 'loar-cnft-cross-chain-v1' as const,
  mintedAt: '2026-12-22T00:00:00.000Z',
  solana: {
    cluster: 'devnet',
    episodePda: '11111111111111111111111111111111',
    mintTxSignature: 'sig',
  },
};

describe('verifyAttestation trusted signers', () => {
  it('accepts a receipt signed by the active trusted key', () => {
    const active = keypair();
    const receipt = signReceipt(active, payload);
    expect(verifyAttestation(receipt, [active.pubKeyB58])).toBe(true);
  });

  it('accepts a receipt signed by a rotated previous key', () => {
    const active = keypair();
    const previous = keypair();
    const receipt = signReceipt(previous, payload);
    expect(verifyAttestation(receipt, [active.pubKeyB58, previous.pubKeyB58])).toBe(true);
  });

  it('rejects a self-signed receipt whose signer is not trusted', () => {
    const trusted = keypair();
    const attacker = keypair();
    const receipt = signReceipt(attacker, payload);
    expect(verifyAttestation(receipt, [trusted.pubKeyB58])).toBe(false);
  });

  it('rejects when the trusted set is empty', () => {
    const active = keypair();
    const receipt = signReceipt(active, payload);
    expect(verifyAttestation(receipt, [])).toBe(false);
  });

  it('rejects a malformed signer or signature length', () => {
    const active = keypair();
    const receipt = signReceipt(active, payload);
    expect(verifyAttestation({ ...receipt, signer: 'abc' }, [active.pubKeyB58])).toBe(false);
    expect(verifyAttestation({ ...receipt, sig: 'abc' }, [active.pubKeyB58])).toBe(false);
  });

  it('rejects a receipt with the wrong schema', () => {
    const active = keypair();
    const receipt = signReceipt(active, payload);
    expect(
      verifyAttestation({ ...receipt, schema: 'other' as SignedAttestation['schema'] }, [
        active.pubKeyB58,
      ])
    ).toBe(false);
  });
});

void ED25519_PKCS8_PREFIX;
