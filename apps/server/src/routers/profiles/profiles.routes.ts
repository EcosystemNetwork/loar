/**
 * User Profiles Router
 *
 * CRUD operations for user profiles with customizable layout,
 * privacy controls (public/private), and portfolio settings.
 */
import { z } from 'zod';
import { protectedProcedure, publicProcedure, requirePermission, router } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { trackQuests } from '../../services/quest-tracker';
import { isAccountId } from '../../lib/account-id';
import { accountName, getAccountName, isUsernameAllowed } from '../../services/account-names';
import { approvedUniverses, createdAtMs, pageAfter } from '../../services/showcase';

const profilesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('profiles');
};

// Partial-update helper that tolerates a missing profile doc. The full
// `upsert` mutation requires a username — but small toggles (visibility,
// web3 mode, layout) can fire before a user has run that flow, and a
// raw `.update()` would 500 with NOT_FOUND. Mirrors the conditional-
// `createdAt` pattern from `upsert` so we don't clobber the original
// creation timestamp on subsequent writes.
async function upsertProfileFields(uid: string, fields: Record<string, unknown>) {
  const ref = profilesCol().doc(uid);
  const now = new Date();
  await db!.runTransaction(async (txn) => {
    const doc = await txn.get(ref);
    txn.set(
      ref,
      {
        ...fields,
        uid,
        updatedAt: now,
        ...(doc.exists ? {} : { createdAt: now }),
      },
      { merge: true }
    );
  });
}

const profileLayoutSchema = z.object({
  theme: z.enum(['default', 'minimal', 'cinematic', 'neon', 'retro']).default('default'),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#8b5cf6'),
  bannerUrl: z.string().url().optional(),
  showStats: z.boolean().default(true),
  gridColumns: z.enum(['2', '3', '4']).default('3'),
  featuredContentIds: z.array(z.string()).max(6).default([]),
});

const profileSchema = z.object({
  /** Blank shows the username instead. */
  displayName: z.string().trim().max(50).default(''),
  username: z
    .string()
    .min(3)
    .max(30)
    .regex(
      /^[a-zA-Z0-9_-]+$/,
      'Username can only contain letters, numbers, hyphens, and underscores'
    ),
  bio: z.string().max(500).default(''),
  avatarUrl: z.string().url().optional(),
  visibility: z.enum(['public', 'private']).default('private'),
  tags: z.array(z.string().max(20)).max(10).default([]),
  socialLinks: z
    .object({
      website: z.string().url().optional(),
      twitter: z.string().max(50).optional(),
      youtube: z.string().max(100).optional(),
      discord: z.string().max(50).optional(),
      instagram: z.string().max(50).optional(),
      tiktok: z.string().max(50).optional(),
      github: z.string().max(50).optional(),
      linkedin: z.string().max(100).optional(),
      twitch: z.string().max(50).optional(),
      farcaster: z.string().max(50).optional(),
      lens: z.string().max(50).optional(),
      telegram: z.string().max(50).optional(),
      bluesky: z.string().max(100).optional(),
      spotify: z.string().max(100).optional(),
      soundcloud: z.string().max(100).optional(),
    })
    .default({}),
  customLinks: z
    .array(
      z.object({
        label: z.string().min(1).max(30),
        url: z
          .string()
          .url()
          .refine((u) => u.startsWith('https://'), { message: 'Links must use HTTPS' }),
      })
    )
    .max(10)
    .default([]),
  layout: profileLayoutSchema.optional(),
});

type ProfileData = {
  displayName?: string;
  username: string;
  bio?: string;
  avatarUrl?: string;
  visibility?: 'public' | 'private';
  tags?: string[];
  socialLinks?: Record<string, string | undefined>;
  customLinks?: { label: string; url: string }[];
  layout?: Record<string, unknown>;
  uid?: string;
  contentCount?: number;
  followerCount?: number;
  followingCount?: number;
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

/** What anyone may see of a profile. A private one shows only who it is. */
function publicProfile(id: string, data: ProfileData) {
  const { name, username, avatarUrl } = accountName(data);
  if (data.visibility === 'private') {
    return { id, displayName: name, username, avatarUrl, visibility: 'private' as const };
  }
  return { id, ...data, displayName: name };
}

export const profilesRouter = router({
  /** Get the current user's profile */
  me: protectedProcedure.use(requirePermission('profiles.read')).query(async ({ ctx }) => {
    const doc = await profilesCol().doc(ctx.user.uid).get();
    if (!doc.exists) return null;
    return { id: doc.id, ...(doc.data() as ProfileData) };
  }),

  /** Get a profile by username (public) */
  getByUsername: publicProcedure
    .input(z.object({ username: z.string() }))
    .query(async ({ input }) => {
      // Older links carry the account ID instead of the username.
      const username: string = input.username.toLowerCase();
      const isId: boolean = isAccountId(username);
      const doc = isId
        ? await profilesCol().doc(username).get()
        : (await profilesCol().where('username', '==', username).limit(1).get()).docs[0];
      return doc?.exists ? publicProfile(doc.id, doc.data() as ProfileData) : null;
    }),

  /** Get a profile by uid (public, respects privacy) */
  getByUid: publicProcedure.input(z.object({ uid: z.string() })).query(async ({ input }) => {
    const doc = await profilesCol().doc(input.uid).get();
    if (!doc.exists) return null;

    return publicProfile(doc.id, doc.data() as ProfileData);
  }),

  /** Just the name to show for an account. Used wherever the UI has only an account ID. */
  nameOf: publicProcedure
    .input(z.object({ uid: z.string().min(1).max(100) }))
    .query(({ input }) => getAccountName(input.uid)),

  /** Create or update the current user's profile */
  upsert: protectedProcedure.input(profileSchema).mutation(async ({ ctx, input }) => {
    const usernameLower = input.username.toLowerCase();
    const now = new Date();

    // Use a transaction to prevent username race conditions
    const result = await db!.runTransaction(async (txn) => {
      const existingSnap = await txn.get(
        profilesCol().where('username', '==', usernameLower).limit(1)
      );

      if (!existingSnap.empty && existingSnap.docs[0].id !== ctx.user.uid) {
        throw new Error('Username is already taken');
      }

      const ref = profilesCol().doc(ctx.user.uid);
      const doc = await txn.get(ref);

      // Someone who already has the name may keep it.
      if (!isUsernameAllowed(usernameLower) && doc.data()?.username !== usernameLower) {
        throw new Error('That username is not available');
      }

      const profileData = {
        ...input,
        username: usernameLower,
        uid: ctx.user.uid,
        updatedAt: now,
        ...(doc.exists ? {} : { createdAt: now }),
      };

      txn.set(ref, profileData, { merge: true });
      return { id: ctx.user.uid, ...profileData };
    });

    trackQuests(ctx.user.uid, [{ questId: 'complete_profile' }]);
    return result;
  }),

  /** Update just the layout/theme settings */
  updateLayout: protectedProcedure.input(profileLayoutSchema).mutation(async ({ ctx, input }) => {
    await upsertProfileFields(ctx.user.uid, { layout: input });
    return { ok: true };
  }),

  /** Toggle visibility between public and private */
  setVisibility: protectedProcedure
    .input(z.object({ visibility: z.enum(['public', 'private']) }))
    .mutation(async ({ ctx, input }) => {
      await upsertProfileFields(ctx.user.uid, { visibility: input.visibility });
      return { ok: true, visibility: input.visibility };
    }),

  /** Toggle Web3 mode (progressive disclosure) */
  setWeb3Mode: protectedProcedure
    .input(z.object({ web3Enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await upsertProfileFields(ctx.user.uid, { web3Enabled: input.web3Enabled });
      return { ok: true, web3Enabled: input.web3Enabled };
    }),

  /** Check if a username is available */
  checkUsername: publicProcedure
    .input(z.object({ username: z.string().min(3).max(30) }))
    .query(async ({ input }) => {
      if (!isUsernameAllowed(input.username)) return { available: false };
      const snapshot = await profilesCol()
        .where('username', '==', input.username.toLowerCase())
        .limit(1)
        .get();
      return { available: snapshot.empty };
    }),

  /** Browse public profiles with optional search */
  discover: publicProcedure
    .input(
      z.object({
        search: z.string().optional(),
        tags: z.array(z.string()).optional(),
        limit: z.number().min(1).max(50).default(20),
        cursor: z.string().optional(),
      })
    )
    .query(async ({ input }) => {
      // Only people behind approved universes are listed; signing up is not enough.
      const owners = [...new Set((await approvedUniverses()).values())].filter(Boolean);
      const docs = (await Promise.all(owners.map((uid) => profilesCol().doc(uid).get())))
        .filter((doc) => doc.exists && doc.data()!.visibility === 'public')
        .sort((a, b) => createdAtMs(b.data()!.createdAt) - createdAtMs(a.data()!.createdAt));
      const { page, nextCursor } = pageAfter(docs, input.limit, input.cursor);
      const profiles = page.map((doc) => {
        const data = doc.data()!;
        return {
          id: doc.id,
          displayName: accountName(data).name,
          username: accountName(data).username ?? doc.id,
          bio: data.bio || '',
          avatarUrl: data.avatarUrl || null,
          tags: data.tags || [],
          layout: {
            theme: data.layout?.theme || 'default',
            accentColor: data.layout?.accentColor || '#8b5cf6',
          },
          contentCount: data.contentCount || 0,
          createdAt: data.createdAt?.toDate?.()?.toISOString?.() || null,
        };
      });

      // Client-side search filter (Firestore doesn't support full-text search)
      let filtered = profiles;
      if (input.search) {
        const s = input.search.toLowerCase();
        filtered = profiles.filter(
          (p) =>
            p.displayName.toLowerCase().includes(s) ||
            p.username.toLowerCase().includes(s) ||
            p.bio.toLowerCase().includes(s) ||
            p.tags.some((t: string) => t.toLowerCase().includes(s))
        );
      }

      if (input.tags && input.tags.length > 0) {
        const filterTags = input.tags.map((t) => t.toLowerCase());
        filtered = filtered.filter((p) =>
          p.tags.some((t: string) => filterTags.includes(t.toLowerCase()))
        );
      }

      return {
        profiles: filtered,
        nextCursor,
      };
    }),
});

export type ProfilesRouter = typeof profilesRouter;
