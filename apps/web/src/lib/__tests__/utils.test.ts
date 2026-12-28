/**
 * Unit tests for lib/utils.ts: class names and the id-shape helpers.
 *
 * NOTE: `normalizeUniverseId` here is the lightweight lib/utils.ts copy
 * (`0x…` lowercase only). The fuller one in lib/normalizeUniverseId.ts has its
 * own test file.
 */
import { describe, expect, it } from 'vitest';
import { cn, isEvmAddress, normalizeUniverseId } from '../utils';

const EVM_LOWER = '0x1234567890abcdef1234567890abcdef12345678';
const EVM_MIXED = '0xAbCdEf0123456789AbCdEf0123456789AbCdEf01';
const SOL_PDA = 'HqrhXafqEr9Em6RN9GQXNSF8i5ktEnBW2vXXPtHf1nBW'; // 43 base58 chars

describe('cn', () => {
  it('merges class names and resolves Tailwind conflicts (last wins)', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
  });
  it('applies clsx conditionals and drops falsy values', () => {
    expect(cn('a', (0 as number) > 1 && 'b', null, undefined, ['c', { d: true, e: false }])).toBe(
      'a c d'
    );
  });
  it('returns "" for no meaningful input', () => {
    expect(cn()).toBe('');
    expect(cn(false, null, undefined)).toBe('');
  });
});

describe('isEvmAddress', () => {
  it('accepts 0x + exactly 40 hex chars, any case', () => {
    expect(isEvmAddress(EVM_LOWER)).toBe(true);
    expect(isEvmAddress(EVM_MIXED)).toBe(true);
  });
  it('rejects wrong length, missing prefix, and non-hex', () => {
    expect(isEvmAddress('0x' + 'a'.repeat(39))).toBe(false);
    expect(isEvmAddress('0x' + 'a'.repeat(41))).toBe(false);
    expect(isEvmAddress('a'.repeat(40))).toBe(false);
    expect(isEvmAddress('0x' + 'g'.repeat(40))).toBe(false);
  });
  it('rejects a Solana base58 address', () => {
    expect(isEvmAddress(SOL_PDA)).toBe(false);
  });
});

describe('normalizeUniverseId', () => {
  it('lowercases an EVM address', () => {
    expect(normalizeUniverseId(EVM_MIXED)).toBe(EVM_MIXED.toLowerCase());
  });
  it('leaves a Solana PDA case-sensitive (lowercasing it would 404)', () => {
    expect(normalizeUniverseId(SOL_PDA)).toBe(SOL_PDA);
  });
  it('passes a non-address id through untouched', () => {
    expect(normalizeUniverseId('Fallout-Fogline')).toBe('Fallout-Fogline');
  });
});
