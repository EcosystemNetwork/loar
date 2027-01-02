/**
 * What people are called.
 *
 * Accounts are keyed by an opaque `0x…` ID (lib/account-id.ts) that nobody
 * should have to read. Everyone gets a username at sign-in, which they can
 * change on their profile, and anything shown to people uses the names here.
 */
import { randomInt } from 'node:crypto';
import { db } from '../lib/firebase';
import { isAccountId } from '../lib/account-id';

/** For accounts that have not been given a username yet. */
export const UNNAMED = 'Unnamed creator';

export interface AccountName {
  username: string | null;
  /** The one they wrote themselves, if any. */
  displayName: string | null;
  /** What to show: display name, else username, else UNNAMED. Never an account ID. */
  name: string;
  avatarUrl: string | null;
}

const profiles = () => db.collection('profiles');

/** Profile document ID. Old base58 IDs are case-sensitive, `0x` ones are stored in lower case. */
const profileId = (uid: string) => (isAccountId(uid) ? uid.toLowerCase() : uid);

/** `0x1234…abcd`: the profile form used to fill this in as the display name. */
const looksLikeId = (value: string) => /^0x[0-9a-f]{3,}/i.test(value);

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null;

/** The name to show for a profile document, or for a missing one. */
export function accountName(profile: Record<string, unknown> | null | undefined): AccountName {
  const username = text(profile?.username);
  const written = text(profile?.displayName);
  const displayName = written && !looksLikeId(written) ? written : null;
  return {
    username,
    displayName,
    name: displayName ?? username ?? UNNAMED,
    avatarUrl: text(profile?.avatarUrl),
  };
}

/** Names for many accounts in one read. Every ID passed in has an entry. */
export async function getAccountNames(uids: Iterable<string>): Promise<Map<string, AccountName>> {
  // An ID with a slash would be read as a document path.
  const wanted = [...new Set(uids)];
  const ids = [...new Set(wanted.filter((uid) => uid && !uid.includes('/')).map(profileId))];
  const docs = ids.length ? await db.getAll(...ids.map((id) => profiles().doc(id))) : [];
  const byId = new Map(docs.map((doc) => [doc.id, doc.data()]));
  return new Map(wanted.map((uid) => [uid, accountName(byId.get(profileId(uid)))]));
}

export async function getAccountName(uid: string): Promise<AccountName> {
  return (await getAccountNames([uid])).get(uid)!;
}

// `edit` is a page under /profile. The rest could pass for staff.
const RESERVED = new Set(['edit', 'me', 'admin', 'administrator', 'loar', 'moderator', 'support']);

/** False for names that would read as an account ID, a page or a member of staff. */
export function isUsernameAllowed(username: string): boolean {
  return !looksLikeId(username) && !RESERVED.has(username.toLowerCase());
}

const FIRST =
  'amber bold brave bright calm clever cosmic crimson daring dusty eager electric gentle golden hidden indigo jolly keen lively lucky lunar mellow midnight misty noble quick quiet rapid silver solar steady sunny swift velvet vivid wandering wild witty'.split(
    ' '
  );
const SECOND =
  'badger beacon canyon comet coral crow dragon ember falcon fern fox gecko harbor hawk heron ibis lantern lynx maple meadow meteor nebula orchid otter owl panda pepper phoenix raven reef river robin sparrow storm tiger walrus willow wolf'.split(
    ' '
  );

/** For example `quiet-comet-48213`. Says nothing about the person's email or phone. */
export function randomUsername(): string {
  const pick = (words: string[]) => words[randomInt(words.length)];
  return `${pick(FIRST)}-${pick(SECOND)}-${randomInt(10_000, 100_000)}`;
}

/** The account's username, giving it a random one if it has none. Safe to repeat. */
export async function ensureUsername(uid: string): Promise<string> {
  const id = profileId(uid);
  const ref = profiles().doc(id);
  const existing = text((await ref.get()).data()?.username);
  if (existing) return existing;

  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = randomUsername();
    const username = await db.runTransaction(async (tx) => {
      const taken = await tx.get(profiles().where('username', '==', candidate).limit(1));
      const doc = await tx.get(ref);
      const current = text(doc.data()?.username);
      if (current) return current;
      if (!taken.empty) return null;
      const now = new Date();
      tx.set(
        ref,
        {
          uid: id,
          username: candidate,
          updatedAt: now,
          ...(doc.exists ? {} : { createdAt: now, visibility: 'private' }),
        },
        { merge: true }
      );
      return candidate;
    });
    if (username) return username;
  }
  throw new Error('Could not find a free username');
}
