import { describe, expect, it } from 'vitest';
import { subscriptionGrantsHolderAccess } from '../routers/privateSection/privateSection.access';
import { mintVoiceSessionToken, VOICE_SESSION_MAX_DURATION_SEC } from '../services/voice-session';

describe('FREE subscription does not unlock private vault', () => {
  it('treats FREE as rank 0, matching subscriptions.hasAccess', () => {
    expect(subscriptionGrantsHolderAccess('FREE')).toBe(false);
    expect(subscriptionGrantsHolderAccess(undefined)).toBe(false);
    expect(subscriptionGrantsHolderAccess('BASIC')).toBe(true);
    expect(subscriptionGrantsHolderAccess('PREMIUM')).toBe(true);
    expect(subscriptionGrantsHolderAccess('VIP')).toBe(true);
  });
});

describe('voice session metering claims', () => {
  it('embeds a hard session duration cap in the signed token', () => {
    const { token } = mintVoiceSessionToken(
      { universeId: '0xabc', mode: 'character', entityId: 'e1', uid: 'u1' },
      'secret'
    );
    const payload = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString('utf8'));
    expect(payload.maxDurationSec).toBe(VOICE_SESSION_MAX_DURATION_SEC);
    expect(payload.maxDurationSec).toBeGreaterThan(0);
  });
});
