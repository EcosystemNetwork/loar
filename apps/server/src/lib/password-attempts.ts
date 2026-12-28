/**
 * Caps password guesses per phone number, whichever IP they come from.
 *
 * A guess is counted before the password is checked, so many requests sent at
 * once cannot all slip under the cap. A correct password clears the count.
 */
import { db, firebaseAvailable } from './firebase';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;

interface Attempts {
  attempts: number;
  windowStart: number;
}

const memory = new Map<string, Attempts>(); // Local development without Firestore.

/** The updated count, or null when the cap is reached. */
function next(prev: Partial<Attempts> | undefined, now: number): Attempts | null {
  const live = !!prev?.windowStart && now - prev.windowStart < WINDOW_MS;
  const attempts = live ? (prev?.attempts ?? 0) : 0;
  if (attempts >= MAX_ATTEMPTS) return null;
  return { attempts: attempts + 1, windowStart: live ? prev!.windowStart! : now };
}

/** Count one guess. False when this number has used them up for now. */
export async function takePasswordAttempt(phone: string): Promise<boolean> {
  const now = Date.now();
  if (!firebaseAvailable) {
    const updated = next(memory.get(phone), now);
    if (updated) memory.set(phone, updated);
    return !!updated;
  }
  const ref = db.collection('authPasswordAttempts').doc(phone);
  return db.runTransaction<boolean>(async (tx) => {
    const doc = await tx.get(ref);
    const updated = next(doc.exists ? (doc.data() as Attempts) : undefined, now);
    if (!updated) return false;
    tx.set(ref, { ...updated, expiresAt: new Date(updated.windowStart + WINDOW_MS) });
    return true;
  });
}

export async function clearPasswordAttempts(phone: string): Promise<void> {
  if (firebaseAvailable) await db.collection('authPasswordAttempts').doc(phone).delete();
  else memory.delete(phone);
}
