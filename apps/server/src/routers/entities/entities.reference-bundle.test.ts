import { describe, expect, it } from 'vitest';
import { laterBundleDate, readBundleTimestamp } from './entities.reference-bundle';

describe('readBundleTimestamp', () => {
  it('accepts a Date', () => {
    const value = new Date('2024-01-02T03:04:05.000Z');
    expect(readBundleTimestamp(value)?.toISOString()).toBe('2024-01-02T03:04:05.000Z');
  });

  it('accepts an ISO string', () => {
    expect(readBundleTimestamp('2024-06-01T00:00:00.000Z')?.toISOString()).toBe(
      '2024-06-01T00:00:00.000Z'
    );
  });

  it('accepts a Firestore Timestamp-like object without getTime', () => {
    const stamp = {
      seconds: 1_700_000_000,
      nanoseconds: 0,
      toDate() {
        return new Date(this.seconds * 1000);
      },
    };
    expect(readBundleTimestamp(stamp)?.getTime()).toBe(1_700_000_000_000);
    expect(typeof (stamp as { getTime?: unknown }).getTime).toBe('undefined');
  });

  it('accepts a serialized Timestamp with _seconds', () => {
    expect(readBundleTimestamp({ _seconds: 42, _nanoseconds: 0 })?.getTime()).toBe(42_000);
  });

  it('returns null for empty values', () => {
    expect(readBundleTimestamp(null)).toBeNull();
    expect(readBundleTimestamp(undefined)).toBeNull();
    expect(readBundleTimestamp('not-a-date')).toBeNull();
  });
});

describe('laterBundleDate', () => {
  it('keeps a real Date when the stored value is a Timestamp object', () => {
    const current = new Date(0);
    const merged = laterBundleDate(current, { seconds: 10, nanoseconds: 5_000_000 });
    expect(merged).toBeInstanceOf(Date);
    expect(merged.getTime()).toBe(10_005);
    expect(merged.getTime()).toBeGreaterThan(0);
  });
});
