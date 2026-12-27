/**
 * Unit tests for lib/env.ts — the VITE_ env schema. The tricky part is
 * that empty strings must become undefined, so unset Vite vars pass
 * `.optional()`.
 */
import { describe, expect, it } from 'vitest';
import { envSchema } from '../env';

describe('envSchema — optionalString', () => {
  it('accepts a real value', () => {
    const r = envSchema.parse({ VITE_SERVER_URL: 'https://api.example.com' });
    expect(r.VITE_SERVER_URL).toBe('https://api.example.com');
  });

  it('coerces "" to undefined so an unset var still validates', () => {
    const r = envSchema.parse({ VITE_SERVER_URL: '' });
    expect(r.VITE_SERVER_URL).toBeUndefined();
  });

  it('leaves a genuinely absent key undefined', () => {
    expect(envSchema.parse({}).VITE_RELEASE).toBeUndefined();
  });
});

describe('envSchema — overall', () => {
  it('safeParse succeeds on a fully-empty env (every field optional)', () => {
    expect(envSchema.safeParse({}).success).toBe(true);
  });

  it('passes through the full public config set', () => {
    const full = {
      VITE_SERVER_URL: 'https://api',
      VITE_PINATA_GATEWAY_URL: 'https://gw',
      VITE_FIREBASE_PROJECT_ID: 'proj',
      VITE_POSTHOG_KEY: 'phc_x',
    };
    expect(envSchema.parse(full)).toMatchObject(full);
  });
});
