/**
 * EVM→Solana recipient validation (Wave 2, Medium). The recipient was only
 * regex-checked, so malformed, wrong-length or off-curve (PDA) addresses
 * passed, locked the EVM-side funds in the vault, and then failed the
 * Token-2022 ATA derivation at mint time.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import bs58 from 'bs58';
import { Keypair, PublicKey } from '@solana/web3.js';
import {
  assertSolanaRecipient,
  checkSolanaRecipient,
  InvalidSolanaRecipientError,
} from '../lib/solana-recipient';
import { bridgeRoutes } from '../routes/bridge';
import { bridgeEvmToSol } from '../lib/bridge-custodial';

const WALLET = Keypair.generate().publicKey.toBase58();
const [PDA] = PublicKey.findProgramAddressSync(
  [Buffer.from('vault')],
  new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
);
const OFF_CURVE = PDA.toBase58();
const SHORT = bs58.encode(Buffer.alloc(31, 7)); // 31 bytes
const LONG = bs58.encode(Buffer.alloc(33, 7)); // 33 bytes

describe('checkSolanaRecipient', () => {
  it('accepts a real wallet public key', () => {
    expect(checkSolanaRecipient(WALLET)).toEqual({ ok: true, address: WALLET });
  });

  it.each([
    ['empty', '', 'invalid_base58'],
    ['non-base58 characters', 'O0Il' + WALLET.slice(4), 'invalid_base58'],
    ['an EVM address', '0x1234567890abcdef1234567890abcdef12345678', 'invalid_base58'],
    ['a 31-byte value', SHORT, 'wrong_length'],
    ['a 33-byte value', LONG, 'wrong_length'],
    ['the all-zero default key', PublicKey.default.toBase58(), 'default_key'],
    ['an off-curve PDA', OFF_CURVE, 'off_curve'],
  ])('rejects %s', (_label, input, reason) => {
    expect(checkSolanaRecipient(input)).toEqual({ ok: false, reason });
  });

  it('confirms the PDA really is off-curve (would fail ATA derivation)', () => {
    expect(PublicKey.isOnCurve(PDA.toBytes())).toBe(false);
  });

  it('assertSolanaRecipient throws a typed error', () => {
    expect(() => assertSolanaRecipient(OFF_CURVE)).toThrow(InvalidSolanaRecipientError);
  });
});

describe('bridge entry points reject bad Solana recipients before locking funds', () => {
  const app = new Hono().route('/api/bridge', bridgeRoutes);
  const quote = (recipient: string) =>
    app.request('/api/bridge/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'Sepolia', to: 'Solana', amount: '10', recipient }),
    });

  it.each([
    ['off-curve', OFF_CURVE],
    ['wrong length', SHORT],
    ['malformed', 'not-a-solana-address-at-all-xxxxxxxx'],
  ])('POST /quote returns 400 for a %s recipient', async (_l, recipient) => {
    const res = await quote(recipient);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.issues[0].path).toEqual(['recipient']);
  });

  it('POST /quote does not reject a valid wallet on recipient grounds', async () => {
    const res = await quote(WALLET);
    expect(res.status).not.toBe(400);
  });

  it('bridgeEvmToSol throws before config, caps or any EVM transfer', async () => {
    await expect(
      bridgeEvmToSol({ userId: 'u', amountBaseUnits: '1000', recipient: OFF_CURVE })
    ).rejects.toBeInstanceOf(InvalidSolanaRecipientError);
  });
});
