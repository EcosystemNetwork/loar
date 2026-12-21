import { describe, expect, it } from 'vitest';
import {
  comfyDimensions,
  DEFAULT_LIMITS,
  fitsSize,
  idleReason,
  MAX_FAILURES_IN_A_ROW,
  shareDay,
  shareLimitsSchema,
} from '../services/gpu-agent';

const at = (iso: string) => new Date(iso);
const limits = (over: object) => ({ limits: { ...DEFAULT_LIMITS, ...over } });

describe('when a shared GPU takes clips', () => {
  it('takes them any time by default', () => {
    expect(idleReason({}, at('2026-01-01T03:00:00Z'))).toBeNull();
  });

  it('keeps to daytime hours, stopping on the hour', () => {
    const gpu = limits({ hours: { start: 9, end: 17 } });
    expect(idleReason(gpu, at('2026-01-01T08:59:59Z'))).toBe('hours');
    expect(idleReason(gpu, at('2026-01-01T09:00:00Z'))).toBeNull();
    expect(idleReason(gpu, at('2026-01-01T16:59:59Z'))).toBeNull();
    expect(idleReason(gpu, at('2026-01-01T17:00:00Z'))).toBe('hours');
  });

  it("handles hours past midnight in the host's own time zone", () => {
    const gpu = limits({ hours: { start: 22, end: 8 }, timeZone: 'America/Los_Angeles' });
    expect(idleReason(gpu, at('2026-01-02T05:59:00Z'))).toBe('hours'); // 21:59 there
    expect(idleReason(gpu, at('2026-01-02T06:00:00Z'))).toBeNull(); // 22:00
    expect(idleReason(gpu, at('2026-01-02T08:30:00Z'))).toBeNull(); // 00:30
    expect(idleReason(gpu, at('2026-01-02T16:00:00Z'))).toBe('hours'); // 08:00
  });

  it("counts the daily limit from the host's midnight", () => {
    const gpu = {
      ...limits({ dailyClips: 2, timeZone: 'America/Los_Angeles' }),
      sharedToday: { day: '2026-01-01', clips: 2 },
    };
    expect(shareDay(gpu.limits, at('2026-01-02T07:59:00Z'))).toBe('2026-01-01');
    expect(idleReason(gpu, at('2026-01-02T07:59:00Z'))).toBe('daily-limit');
    expect(idleReason(gpu, at('2026-01-02T08:00:00Z'))).toBeNull();
  });

  it('stops after repeated failures or while the host is using it', () => {
    expect(idleReason({ failuresInARow: MAX_FAILURES_IN_A_ROW - 1 })).toBeNull();
    expect(idleReason({ failuresInARow: MAX_FAILURES_IN_A_ROW })).toBe('failing');
    expect(idleReason({ busy: true })).toBe('busy');
  });

  it.each(['16:9', '9:16', '1:1'])('tells 480p from 720p for %s', (ratio) => {
    const size = (r: string) => {
      const [width, height] = comfyDimensions(r, ratio);
      return { width, height };
    };
    const small = { ...DEFAULT_LIMITS, maxSize: '480p' as const };
    expect(fitsSize(small, size('480p'))).toBe(true);
    expect(fitsSize(small, size('720p'))).toBe(false);
    expect(fitsSize(DEFAULT_LIMITS, size('720p'))).toBe(true);
  });

  it('rejects limits that make no sense', () => {
    const ok = (over: object) =>
      shareLimitsSchema.safeParse({ ...DEFAULT_LIMITS, ...over }).success;
    expect(ok({})).toBe(true);
    expect(ok({ timeZone: 'Mars/Olympus' })).toBe(false);
    expect(ok({ hours: { start: 5, end: 5 } })).toBe(false);
    expect(ok({ hours: { start: 0, end: 24 } })).toBe(false);
    expect(ok({ dailyClips: 0 })).toBe(false);
  });
});
