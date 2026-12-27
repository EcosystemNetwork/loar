/**
 * Phone sign-in codes via Twilio Verify.
 *
 * Twilio creates, sends and checks the code. It also blocks most SMS-pumping
 * fraud, which a plain "send a text" API does not.
 *
 * Env (all three required, otherwise phone sign-in is off):
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_VERIFY_SERVICE_SID
 */
const TIMEOUT_MS = 10_000;

function config() {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const service = process.env.TWILIO_VERIFY_SERVICE_SID;
  return sid && token && service ? { sid, token, service } : null;
}

export function isSmsConfigured(): boolean {
  return config() !== null;
}

async function call(path: string, form: Record<string, string>): Promise<Response> {
  const c = config();
  if (!c) throw new Error('Twilio Verify is not configured');
  return fetch(`https://verify.twilio.com/v2/Services/${c.service}/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${c.sid}:${c.token}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** Text a sign-in code to an E.164 number. */
export async function sendPhoneCode(phone: string): Promise<void> {
  const res = await call('Verifications', { To: phone, Channel: 'sms' });
  if (!res.ok) throw new Error(`Twilio Verify ${res.status}`);
}

/** True when the code is right. A wrong, used or expired code returns false. */
export async function checkPhoneCode(phone: string, code: string): Promise<boolean> {
  const res = await call('VerificationCheck', { To: phone, Code: code });
  // 404: expired, already used, or too many attempts. 429: attempt limit hit.
  if (res.status === 404 || res.status === 429) return false;
  if (!res.ok) throw new Error(`Twilio Verify ${res.status}`);
  const body = (await res.json()) as { status?: string };
  return body.status === 'approved';
}
