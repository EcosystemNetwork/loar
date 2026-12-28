/**
 * Who may use NPCs while they are a prototype: talking to characters, setting
 * them up, and the NPC calls in the Universe API.
 *
 * `NPC_ALLOWED_EMAILS` (comma-separated) lists them. Unset means nobody. The
 * addresses stay out of the code because the repository is public.
 */
import { db, firebaseAvailable } from '../lib/firebase';
import { parseEmail } from '../lib/accounts';

const CACHE_TTL_MS = 60_000;
let cache: { emails: string; ids: Set<string>; at: number } | null = null;

/** Account IDs of the listed emails. */
async function allowedIds(): Promise<Set<string>> {
  const emails = process.env.NPC_ALLOWED_EMAILS ?? '';
  if (cache && cache.emails === emails && Date.now() - cache.at < CACHE_TTL_MS) return cache.ids;

  const keys = emails
    .split(',')
    .map(parseEmail)
    .filter((e): e is string => e !== null);
  // Only sign-in writes these records, after the email is verified. `users.email`
  // is a copy for support, so it isn't used here.
  const docs =
    keys.length && firebaseAvailable
      ? await db.getAll(...keys.map((key) => db.collection('userAccounts').doc(key)))
      : [];
  const ids = new Set(
    docs
      .map((d) => d.data()?.walletAddress)
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.toLowerCase())
  );
  cache = { emails, ids, at: Date.now() };
  return ids;
}

/** Fails closed. An API key counts as the account that owns it. */
export async function canUseNpcs(user: { uid: string } | null | undefined): Promise<boolean> {
  if (!user) return false;
  try {
    return (await allowedIds()).has(user.uid.toLowerCase());
  } catch (err) {
    console.error('[npc-access] lookup failed:', err);
    return false;
  }
}

export const NPC_CLOSED_MESSAGE = 'NPCs are not open to this account yet';
