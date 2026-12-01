import { describe, expect, it } from 'vitest';
import { sseListenerAllowed, sseRequestAuthorized } from '../src/sse-auth';

describe('MCP SSE authentication', () => {
  it('refuses a public listener with no token', () => {
    expect(sseListenerAllowed('0.0.0.0', undefined)).toBe(false);
    expect(sseListenerAllowed('0.0.0.0', 'short')).toBe(false);
    expect(sseListenerAllowed('127.0.0.1', undefined)).toBe(true);
    expect(sseListenerAllowed('0.0.0.0', 'sse-listener-token')).toBe(true);
  });

  it('requires the bearer token on a public listener', () => {
    const token = 'sse-listener-token';
    expect(sseRequestAuthorized(undefined, token, '0.0.0.0')).toBe(false);
    expect(sseRequestAuthorized('Bearer wrong-token-value', token, '0.0.0.0')).toBe(false);
    expect(sseRequestAuthorized(`Bearer ${token}`, token, '0.0.0.0')).toBe(true);
  });
});
