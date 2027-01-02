/**
 * Canon Marketplace Router — submit content for universe canon
 * and vote on submissions. The universe's owner and active team members each
 * have one vote.
 */
import { protectedProcedure, publicProcedure, router, requirePermission } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { getStorageManager } from '../../services/storage';
import { resolveActingUid } from '../../services/agentAuth';
import { canPublishCanon, isUniverseAdmin, isUniverseCollaborator } from '../../lib/universe-admin';
import { getMembership } from '../universeTeam/universeTeam.routes';
import { canReadUniverse, readableUniverse } from '../../lib/universe-access';

const submissionsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('canonSubmissions');
};
const canonVotesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('canonVotes');
};
const contentCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('content');
};

async function contentForHash(hash: string) {
  const byHash = await contentCol().where('contentHash', '==', hash).limit(1).get();
  if (!byHash.empty) return byHash.docs[0];
  const byStorage = await contentCol().where('storageContentHash', '==', hash).limit(1).get();
  return byStorage.empty ? null : byStorage.docs[0];
}

const submissionTypeEnum = z.enum(['CHARACTER', 'PLOT_ARC', 'LOCATION', 'LORE_RULE']);

export const marketplaceRouter = router({
  // ---- Submissions ----

  submit: protectedProcedure
    .use(requirePermission('marketplace.submit'))
    .input(
      z.object({
        universeId: z.string(),
        submissionType: submissionTypeEnum,
        title: z.string().min(1).max(200),
        description: z.string().min(10).max(5000),
        contentHash: z.string(),
        metadataURI: z.string(),
        mediaUrl: z.string().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        const { onBehalfOfUid, ...submitInput } = input;
        const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'marketplace');

        const caller = ctx.user.address ?? ctx.user.uid;
        if (!(await isUniverseCollaborator(submitInput.universeId, caller))) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Only the universe owner and team can submit canon',
          });
        }
        const owned = await contentForHash(submitInput.contentHash);
        if (owned) {
          const creatorUid = String(owned.data()?.creatorUid ?? '');
          const universeId = owned.data()?.universeId as string | undefined;
          const owns = !!creatorUid && creatorUid.toLowerCase() === String(actingUid).toLowerCase();
          const manages = !!universeId && (await isUniverseAdmin(universeId, caller));
          if (!owns && !manages) {
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'You can only submit content you own',
            });
          }
        }

        const submission = {
          ...submitInput,
          creatorUid: actingUid,
          creatorAddress: ctx.user.address || null,
          status: 'VOTING' as const,
          votesFor: 0,
          votesAgainst: 0,
          voterCount: 0,
          votingDeadline: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        const ref = await submissionsCol().add(submission);
        return { id: ref.id, ...submission };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('Error in submit:', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Operation failed',
          cause: error,
        });
      }
    }),

  vote: protectedProcedure
    .input(
      z.object({
        submissionId: z.string(),
        support: z.boolean(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        const subPreRef = submissionsCol().doc(input.submissionId);
        const subPreDoc = await subPreRef.get();
        if (!subPreDoc.exists) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Submission not found' });
        }
        const subPre = subPreDoc.data()!;
        const universeId = String(subPre.universeId || '').toLowerCase();
        if (!universeId) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Submission has no universe association',
          });
        }
        // One vote per person, and only for people the owner trusts with the
        // universe. Opening it to every account would let anyone with spare
        // sign-ups decide someone else's canon.
        const uid = ctx.user.uid.toLowerCase();
        const membership = (await getMembership(universeId, uid)) as { status?: string } | null;
        if (membership?.status !== 'active' && !(await isUniverseAdmin(universeId, uid))) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: "Only the universe's owner and team can vote on canon",
          });
        }

        // Use a deterministic doc ID to prevent duplicate votes atomically
        const voteDocId = `${input.submissionId}_${ctx.user.uid}`;
        const voteRef = canonVotesCol().doc(voteDocId);

        // Run dedup check + vote recording inside a transaction to prevent race conditions
        const voteData = await db.runTransaction(async (tx) => {
          const existingVote = await tx.get(voteRef);
          if (existingVote.exists) throw new Error('Already voted on this submission');

          const subRef = submissionsCol().doc(input.submissionId);
          const subDoc = await tx.get(subRef);
          if (!subDoc.exists) throw new Error('Submission not found');

          const sub = subDoc.data()!;
          if (sub.status !== 'VOTING') throw new Error('Submission is not in voting status');
          if (sub.votingDeadline?.toDate && new Date() > sub.votingDeadline.toDate()) {
            throw new Error('Voting has ended');
          }

          const vote = {
            submissionId: input.submissionId,
            voterUid: ctx.user.uid,
            voterAddress: ctx.user.address || null,
            support: input.support,
            weight: '1',
            votedAt: new Date(),
          };

          tx.set(voteRef, vote);
          tx.update(subRef, {
            votesFor: input.support ? (sub.votesFor || 0) + 1 : sub.votesFor || 0,
            votesAgainst: !input.support ? (sub.votesAgainst || 0) + 1 : sub.votesAgainst || 0,
            voterCount: (sub.voterCount || 0) + 1,
            updatedAt: new Date(),
          });

          return vote;
        });

        return { ok: true, vote: voteData };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        if (error instanceof Error && error.message.includes('Already voted')) {
          throw new TRPCError({ code: 'CONFLICT', message: error.message });
        }
        console.error('Error in vote:', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Operation failed',
          cause: error,
        });
      }
    }),

  finalize: protectedProcedure
    .input(
      z.object({
        submissionId: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const ref = submissionsCol().doc(input.submissionId);
      const doc = await ref.get();
      if (!doc.exists) throw new Error('Submission not found');

      const sub = doc.data()!;
      const caller = ctx.user.address ?? ctx.user.uid;
      if (!(await canPublishCanon(String(sub.universeId || ''), caller))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe owner and canon team can finalize a submission',
        });
      }
      if (sub.status !== 'VOTING') throw new Error('Not in voting status');
      if (new Date() < sub.votingDeadline?.toDate?.()) throw new Error('Voting not ended');

      const accepted = (sub.votesFor || 0) > (sub.votesAgainst || 0);
      const now = new Date();

      await ref.update({
        status: accepted ? 'ACCEPTED' : 'REJECTED',
        finalizedAt: now,
        updatedAt: now,
      });

      // ── On acceptance: pin to IPFS and lock content as canon ──
      if (accepted && sub.contentHash) {
        try {
          const manager = getStorageManager();
          const pinResult = await manager.pinToIPFS(sub.contentHash);

          // Mark the submission as permanently stored
          await ref.update({
            ipfsCid: pinResult.cid,
            ipfsUrl: pinResult.url,
            canonLocked: true,
            canonLockedAt: now,
          });

          // If there's a linked content doc, lock it too
          const contentDoc = await contentForHash(String(sub.contentHash));
          const contentData = contentDoc?.data();
          const lockable =
            !!contentDoc &&
            !!contentData &&
            (String(contentData.creatorUid ?? '').toLowerCase() ===
              String(sub.creatorUid ?? '').toLowerCase() ||
              String(contentData.universeId ?? '') === String(sub.universeId ?? ''));

          if (lockable && contentDoc) {
            await contentDoc.ref.update({
              canonLocked: true,
              canonLockedAt: now,
              canonUniverseId: sub.universeId,
              canonSubmissionId: input.submissionId,
              ipfsCid: pinResult.cid,
              ipfsUrl: pinResult.url,
              updatedAt: now,
            });
          }
        } catch (pinErr) {
          // Non-fatal — canon is accepted even if IPFS pin fails
          // Can be retried later
          console.error('[Canon] IPFS pin failed for accepted submission:', pinErr);
        }
      }

      return { ok: true, accepted };
    }),

  // ---- Browsing ----

  getByUniverse: publicProcedure
    .input(
      z.object({
        universeId: z.string(),
        status: z.enum(['VOTING', 'ACCEPTED', 'REJECTED', 'ALL']).default('ALL'),
        type: submissionTypeEnum.optional(),
        limit: z.number().min(1).max(100).default(20),
      })
    )
    .use(readableUniverse('universeId'))
    .query(async ({ input }) => {
      let query: FirebaseFirestore.Query = submissionsCol().where(
        'universeId',
        '==',
        input.universeId
      );

      if (input.status !== 'ALL') {
        query = query.where('status', '==', input.status);
      }
      if (input.type) {
        query = query.where('submissionType', '==', input.type);
      }

      const snapshot = await query.orderBy('createdAt', 'desc').limit(input.limit).get();

      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }),

  getSubmission: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input, ctx }) => {
      const doc = await submissionsCol().doc(input.id).get();
      if (!doc.exists || !(await canReadUniverse(doc.data()!.universeId, ctx.user))) return null;
      return { id: doc.id, ...doc.data() };
    }),

  getVotes: publicProcedure
    .input(
      z.object({
        submissionId: z.string(),
        limit: z.number().min(1).max(500).default(100),
      })
    )
    .query(async ({ input, ctx }) => {
      const submission = (await submissionsCol().doc(input.submissionId).get()).data();
      if (!submission || !(await canReadUniverse(submission.universeId, ctx.user))) return [];

      const snapshot = await canonVotesCol()
        .where('submissionId', '==', input.submissionId)
        .orderBy('votedAt', 'desc')
        .limit(input.limit)
        .get();

      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }),

  getCanon: publicProcedure
    .input(
      z.object({
        universeId: z.string(),
        limit: z.number().min(1).max(100).default(50),
        /** Opaque doc-id cursor from a previous page's `nextCursor`. */
        cursor: z.string().optional(),
      })
    )
    .use(readableUniverse('universeId'))
    .query(async ({ input }) => {
      let query: FirebaseFirestore.Query = submissionsCol()
        .where('universeId', '==', input.universeId)
        .where('status', '==', 'ACCEPTED')
        .orderBy('finalizedAt', 'desc')
        .orderBy('__name__', 'desc');

      if (input.cursor) {
        const cursorDoc = await submissionsCol().doc(input.cursor).get();
        if (cursorDoc.exists) query = query.startAfter(cursorDoc);
      }

      const snapshot = await query.limit(input.limit).get();

      // Output shape kept as a bare array for backward compatibility (existing
      // web `useCanon` + MCP `getCanon` consumers iterate it directly). To page,
      // pass the `id` of the last returned item as `cursor` on the next call.
      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }),

  mySubmissions: protectedProcedure.query(async ({ ctx }) => {
    const snapshot = await submissionsCol()
      .where('creatorUid', '==', ctx.user.uid)
      .orderBy('createdAt', 'desc')
      .get();

    return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  }),
});
