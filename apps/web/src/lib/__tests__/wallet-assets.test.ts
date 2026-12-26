import { describe, expect, it } from 'vitest';
import { explorerUrl, formatAmount, isZero } from '../wallet-assets';

describe('formatAmount', () => {
  it('groups thousands and trims decimals without losing precision', () => {
    expect(formatAmount('1234567.5000')).toBe('1,234,567.5');
    expect(formatAmount('90071992547409931.1234567')).toBe('90,071,992,547,409,931.123456');
    expect(formatAmount('0')).toBe('0');
  });
  it('never shows a real balance as zero', () => {
    expect(formatAmount('0.0000000012')).toBe('<0.000001');
  });
});

it('isZero only matches zero amounts', () => {
  expect(isZero('0.000')).toBe(true);
  expect(isZero('0.0001')).toBe(false);
});

it('explorerUrl points at the wallet network', () => {
  expect(explorerUrl('sepolia', '0xa')).toBe('https://sepolia.etherscan.io/address/0xa');
  expect(explorerUrl('ethereum', '0xa')).toBe('https://etherscan.io/address/0xa');
  expect(explorerUrl('solana-devnet', 'So1')).toContain('/address/So1?cluster=devnet');
});
