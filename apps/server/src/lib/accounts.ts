/**
 * User accounts — maps an email address or phone number to an account ID.
 *
 * `userAccounts/{email}` or `userAccounts/phone:{E.164 number}` holds the ID in
 * `walletAddress`. That field name is from when IDs were wallet addresses;
 * accounts made then keep the same ID, so their work stays theirs.
 */
import { db, firebaseAvailable } from './firebase';
import { isAccountId, newAccountId } from './account-id';

export type LoginProvider = 'email' | 'google' | 'phone';

export interface UserAccount {
  email?: string;
  phone?: string;
  /** The account ID. */
  walletAddress: string;
  provider: LoginProvider;
  createdAt: Date;
}

export type AccountContact = { email: string } | { phone: string };

/** Lower-cased, trimmed email, or null when it is not a usable address. `/` would break the document path. */
export function parseEmail(email: unknown): string | null {
  if (typeof email !== 'string') return null;
  const value = normalizeEmail(email);
  return value.length <= 255 && /^[^\s@/]+@[^\s@/]+$/.test(value) ? value : null;
}

export function normalizeEmail(email: string): string {
  return email.toLowerCase().trim();
}

/** Normalise to E.164 (`+` and 8–15 digits). Null when it is not a full international number. */
export function normalizePhone(phone: string): string | null {
  const compact = phone.trim().replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
}

/** Document key for a contact. Emails contain `@` and phone keys don't, so the two never collide. */
export function contactKey(contact: AccountContact): string {
  return 'email' in contact ? normalizeEmail(contact.email) : `phone:${contact.phone}`;
}

function isAlreadyExists(err: unknown): boolean {
  const code = (err as { code?: number | string })?.code;
  return code === 6 || code === 'already-exists' || code === 'ALREADY_EXISTS';
}

// Local development without Firestore.
const memAccounts = new Map<string, UserAccount>();

function requireId(account: UserAccount): UserAccount {
  if (!isAccountId(account.walletAddress)) throw new Error('Account record has no valid ID');
  return account;
}

/**
 * Find the account for a contact, or create it. Two first sign-ins at the same
 * moment get the same account: `create()` fails for the loser, which then
 * reads the winner's record.
 */
export async function getOrCreateAccount(
  contact: AccountContact,
  provider: LoginProvider
): Promise<UserAccount> {
  const key = contactKey(contact);
  const build = (id: string): UserAccount => ({
    ...('email' in contact ? { email: key } : { phone: contact.phone }),
    walletAddress: id,
    provider,
    createdAt: new Date(),
  });

  if (!firebaseAvailable) {
    const existing = memAccounts.get(key);
    if (existing) return existing;
    const account = build(newAccountId());
    memAccounts.set(key, account);
    return account;
  }

  const ref = db.collection('userAccounts').doc(key);
  const existing = await ref.get();
  if (existing.exists) return requireId(existing.data() as UserAccount);

  // An old sign-up can have an ID on file without an account record, if that
  // last write failed. Reuse it so the person gets their account back.
  let id = newAccountId();
  if ('email' in contact) {
    const legacy = await db.collection('circleWallets').doc(`email:${key}`).get();
    const legacyId = legacy.exists ? legacy.data()?.address : undefined;
    if (isAccountId(legacyId)) id = legacyId;
  }

  const account = build(id);
  try {
    await ref.create(account);
    return account;
  } catch (err) {
    if (!isAlreadyExists(err)) throw err;
    const winner = await ref.get();
    if (!winner.exists) throw err;
    return requireId(winner.data() as UserAccount);
  }
}
