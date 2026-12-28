/**
 * Password hashing for phone accounts. scrypt from Node's crypto, stored as
 * `scrypt$N$r$p$salt$hash` so the cost can be raised later without breaking
 * passwords already saved.
 */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const COST = { N: 16_384, r: 8, p: 5 }; // OWASP's 16 MB setting
const KEY_BYTES = 32;

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

// Long enough to pass the length rule, and the first ones anybody tries.
const COMMON = new Set([
  '12345678',
  '123456789',
  '1234567890',
  '87654321',
  '11111111',
  '00000000',
  '12341234',
  '11223344',
  '88888888',
  'password',
  'password1',
  'password123',
  'passw0rd',
  'qwertyui',
  'qwerty123',
  'qwertyuiop',
  '1q2w3e4r',
  '1qaz2wsx',
  'iloveyou',
  'abcd1234',
  'abc12345',
  'letmein1',
  'sunshine',
  'princess',
  'football',
]);

/** What is wrong with a new password, or null when it is fine. */
export function passwordProblem(password: string, phone: string): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters`;
  const digits = password.replace(/\D/g, '');
  const isPhone = /^[\d\s()+.-]+$/.test(password) && phone.endsWith(digits);
  if (isPhone || COMMON.has(password.toLowerCase())) {
    return 'That password is too easy to guess. Pick another one';
  }
  return null;
}

function derive(password: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, KEY_BYTES, { N, r, p }, (err, key) =>
      err ? reject(err) : resolve(key)
    )
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const { N, r, p } = COST;
  const key = await derive(password, salt, N, r, p);
  return ['scrypt', N, r, p, salt.toString('base64'), key.toString('base64')].join('$');
}

let decoy: Promise<string> | null = null;

/**
 * True when the password matches. Without a stored hash it does the same work
 * and returns false, so timing does not reveal which numbers have an account.
 */
export async function verifyPassword(
  password: string,
  stored: string | undefined
): Promise<boolean> {
  const hash = stored ?? (await (decoy ??= hashPassword(randomBytes(16).toString('hex'))));
  const [scheme, N, r, p, salt, key] = hash.split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(
    password,
    Buffer.from(salt, 'base64'),
    Number(N),
    Number(r),
    Number(p)
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual) && !!stored;
}
