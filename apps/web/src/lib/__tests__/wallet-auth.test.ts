// @vitest-environment jsdom
/**
 * Unit tests for the read-only session getters in lib/wallet-auth.ts —
 * localStorage-backed UI hints (the real token lives in an httpOnly cookie).
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  getAuthEmail,
  getAuthPhone,
  getSiweAddress,
  getSiweToken,
  hasSession,
  useWalletAuth,
} from '../wallet-auth';

beforeEach(() => localStorage.clear());

describe('getSiweAddress / getAuthEmail', () => {
  it('return null when unset', () => {
    expect(getSiweAddress()).toBeNull();
    expect(getAuthEmail()).toBeNull();
    expect(getAuthPhone()).toBeNull();
  });

  it('return the stored values', () => {
    localStorage.setItem('siwe-address', '0xabc');
    localStorage.setItem('circle-email', 'a@b.com');
    expect(getSiweAddress()).toBe('0xabc');
    expect(getAuthEmail()).toBe('a@b.com');
  });
});

describe('hasSession', () => {
  it('is false with no address or no expiry', () => {
    expect(hasSession()).toBe(false);
    localStorage.setItem('siwe-address', '0xabc');
    expect(hasSession()).toBe(false); // still no expiry
  });

  it('is true while the expiry is in the future', () => {
    localStorage.setItem('siwe-address', '0xabc');
    localStorage.setItem('siwe-expiry', String(Date.now() + 60_000));
    expect(hasSession()).toBe(true);
  });

  it('is false once the expiry has passed', () => {
    localStorage.setItem('siwe-address', '0xabc');
    localStorage.setItem('siwe-expiry', String(Date.now() - 1));
    expect(hasSession()).toBe(false);
  });

  it('is false for a non-numeric expiry', () => {
    localStorage.setItem('siwe-address', '0xabc');
    localStorage.setItem('siwe-expiry', 'soon');
    expect(hasSession()).toBe(false); // Date.now() < NaN → false
  });
});

describe('getSiweToken (deprecated shim)', () => {
  it('returns a placeholder string while a session is valid, null otherwise', () => {
    expect(getSiweToken()).toBeNull();
    localStorage.setItem('siwe-address', '0xabc');
    localStorage.setItem('siwe-expiry', String(Date.now() + 60_000));
    expect(getSiweToken()).toBe('__httpOnly__');
    localStorage.setItem('siwe-expiry', String(Date.now() - 1));
    expect(getSiweToken()).toBeNull();
  });
});

describe('useWalletAuth', () => {
  it('gives an undefined address when signed out, because the API rejects null', () => {
    const { result } = renderHook(() => useWalletAuth());
    expect(result.current.address).toBeUndefined();
  });
});
