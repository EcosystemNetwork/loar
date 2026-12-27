/**
 * Layer 2 — auth
 * Email sign-in: ask for a code, check it, get a session token.
 *
 * Outside production the server returns the code it would have emailed
 * (`_devOtp`), so the round-trip completes without a mailbox. In production it
 * never does, so this layer only proves /auth/email/start works, and later
 * layers that need a session report that they have none.
 */
import type { SmokeConfig } from '../config.ts';
import { rawPost } from '../client.ts';
import { check, type CheckResult } from '../reporter.ts';

export interface AuthResult {
  token: string;
  address: string;
  checks: CheckResult[];
}

export async function runAuthLayer(cfg: SmokeConfig): Promise<AuthResult> {
  const checks: CheckResult[] = [];
  let token = '';
  let address = '';
  let code: string | undefined;
  // A fresh address per run, so the cap of 3 codes per 15 minutes never applies.
  const email = `smoke-${Date.now()}@loar-smoke.test`;

  checks.push(
    await check('POST /auth/email/start → code issued', async () => {
      const { status, body } = await rawPost(cfg, '/auth/email/start', { email });
      const b = body as Record<string, unknown>;
      if (status !== 200) throw new Error(`HTTP ${status}: ${b?.error ?? JSON.stringify(b)}`);
      code = b?._devOtp as string | undefined;
      return code ? 'dev code received' : 'code emailed (production mode)';
    })
  );
  if (!code) return { token, address, checks };

  checks.push(
    await check('POST /auth/email/verify → session token', async () => {
      const { status, body, setCookie } = await rawPost(cfg, '/auth/email/verify', { email, code });
      const b = body as Record<string, unknown>;
      if (status !== 200) throw new Error(`HTTP ${status}: ${b?.error ?? JSON.stringify(b)}`);
      const session = setCookie?.match(/siwe-session=([^;]+)/)?.[1] ?? '';
      if (session.split('.').length !== 3) throw new Error('no session cookie in the response');
      if (typeof b?.address !== 'string') throw new Error('no account ID in the response');
      token = session;
      address = b.address;
      return `account=${address.slice(0, 10)}…`;
    })
  );

  return { token, address, checks };
}
