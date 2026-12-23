/**
 * Canon Marketplace Router — Submit content for universe canon,
 * vote on submissions, license accepted canon
 */
import { protectedProcedure, publicProcedure, router, requirePermission } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { getPlatformConfig, bpsToFraction } from '../../services/platformConfig';
import { randomUUID } from 'crypto';
import { getStorageManager } from '../../services/storage';
import { resolveActingUid } from '../../services/agentAuth';
import { assertContentOperable, assertCanonReadyForMonetization } from '../../lib/content-status';
import { getChainVotingPower } from '../../lib/chain-verify';
import type { Address } from 'viem';
import { CanonMarketplace } from '@loar/abis/addresses';
import { getChainClient } from '../../lib/chain-client';
import { verifyAndClaimTx } from '../../services/tx-verify';
import {
  receiptHasCanonLicensed,
  resolveCanonLicenseFeeWei,
  splitCanonLicenseFee,
} from '../../lib/canon-license-fee';

const CANON_LICENSE_FEE_ABI = [
  {
    name: 'requiredLicenseFee',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'submissionId', type: 'uint256' }],
    outputs: [{ name: 'fee', type: 'uint256' }],
  },
] as const;

const submissionsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('canonSubmissions');
};
const canonVotesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('canonVotes');
};
const canonLicensesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('canonLicenses');
};
const marketplaceSalesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('marketplaceSales');
};
const contentCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('content');
};

const submissionTypeEnum = z.enum(['CHARACTER', 'PLOT_ARC', 'LOCATION', 'LORE_RULE']);

export const marketplaceRouter = router({
  // ---- Submissions ----

  submit: protectedProcedure
    .use(requirePermission('marketplace.submit'))
    .input(
      z.object({
        universeId: z.string(),
        universeToken: z.string(),
        submissionType: submissionTypeEnum,
        title: z.string().min(1).max(200),
        description: z.string().min(10).max(5000),
        contentHash: z.string(),
        metadataURI: z.string(),
        mediaUrl: z.string().optional(),
        submissionFeeTxHash: z.string().optional(),
        /** On-chain uint256 submission id returned by CanonMarketplace.submit(). Enables on-chain finalize/license. */
        onChainSubmissionId: z.string().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        const { onBehalfOfUid, ...submitInput } = input;
        const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'marketplace');

        const submission = {
          ...submitInput,
          onChainSubmissionId: submitInput.onChainSubmissionId ?? null,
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
        // Vote weight is derived server-side from on-chain getVotes/balanceOf
        // — never accept a client-supplied weight. A previous version trusted
        // the client and enabled vote-stuffing by anyone willing to lie about
        // their balance.
        txHash: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        if (!ctx.user.address) {
          throw new TRPCError({
            code: 'UNAUTHORIZED',
            message: 'Wallet address required to vote',
          });
        }

        // Resolve the universe + chain ID + governance token address before
        // hitting the chain. We trust the universe doc, not the submission's
        // `universeToken` field (which originated from client input at submit).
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
        const uniDoc = await db.collection('cinematicUniverses').doc(universeId).get();
        if (!uniDoc.exists) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Universe not found' });
        }
        const uniData = uniDoc.data()!;
        const tokenAddress = String(uniData.tokenAddress || '');
        const chainId = Number(uniData.chainId ?? 11155111); // default sepolia
        if (!tokenAddress || !/^0x[0-9a-fA-F]{40}$/.test(tokenAddress)) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Universe has no governance token configured',
          });
        }

        // Authoritative vote weight from chain. Falls back to balanceOf if
        // the token does not implement IVotes (see chain-verify.ts).
        const weightBig = await getChainVotingPower({
          chainId,
          token: tokenAddress as Address,
          holder: ctx.user.address as Address,
        });
        if (weightBig <= 0n) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'No voting power — hold the universe governance token to vote',
          });
        }
        // Aggregate counters are stored as JS numbers (pre-existing format).
        // For a 18-decimal token this loses precision past ~9e6 whole tokens,
        // but precision in the aggregate is unchanged from before — fixing the
        // counter type is a separate refactor. We DO store the precise weight
        // string on each individual vote doc.
        const weightStr = weightBig.toString();
        const weightNum = Number(weightBig);
        if (!Number.isFinite(weightNum) || weightNum <= 0) {
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Vote weight overflow',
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
            weight: weightStr,
            txHash: input.txHash || null,
            votedAt: new Date(),
          };

          tx.set(voteRef, vote);
          tx.update(subRef, {
            votesFor: input.support ? (sub.votesFor || 0) + weightNum : sub.votesFor || 0,
            votesAgainst: !input.support
              ? (sub.votesAgainst || 0) + weightNum
              : sub.votesAgainst || 0,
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
        /** On-chain tx hash for CanonMarketplace.finalize() — stored for audit when present. */
        txHash: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const ref = submissionsCol().doc(input.submissionId);
      const doc = await ref.get();
      if (!doc.exists) throw new Error('Submission not found');

      const sub = doc.data()!;
      if (sub.status !== 'VOTING') throw new Error('Not in voting status');
      if (new Date() < sub.votingDeadline?.toDate?.()) throw new Error('Voting not ended');

      const accepted = (sub.votesFor || 0) > (sub.votesAgainst || 0);
      const now = new Date();

      // finalizeTxHash is an audit field — only store a hash that really is
      // the caller's successful call to CanonMarketplace (audit R4-8). An
      // unverifiable hash is dropped rather than failing the finalize.
      let finalizeTxHash: string | null = null;
      if (input.txHash && ctx.user.address) {
        try {
          const { verifyAndClaimTx } = await import('../../services/tx-verify');
          await verifyAndClaimTx(
            input.txHash,
            `canon-finalize:${input.submissionId}`,
            ctx.user.uid,
            {
              expectedFrom: ctx.user.address,
              expectedTo: CanonMarketplace['11155111'],
              minConfirmations: 0,
            }
          );
          finalizeTxHash = input.txHash;
        } catch (err) {
          console.warn('[marketplace.finalize] txHash not recorded:', (err as Error).message);
        }
      }

      await ref.update({
        status: accepted ? 'ACCEPTED' : 'REJECTED',
        finalizedAt: now,
        finalizeTxHash,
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
          const contentSnap = await contentCol()
            .where('contentHash', '==', sub.contentHash)
            .limit(1)
            .get();

          if (!contentSnap.empty) {
            await contentSnap.docs[0].ref.update({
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

  getSubmission: publicProcedure.input(z.object({ id: z.string() })).query(async ({ input }) => {
    const doc = await submissionsCol().doc(input.id).get();
    if (!doc.exists) return null;
    return { id: doc.id, ...doc.data() };
  }),

  getVotes: publicProcedure
    .input(
      z.object({
        submissionId: z.string(),
        limit: z.number().min(1).max(500).default(100),
      })
    )
    .query(async ({ input }) => {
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

  // ---- Licensing ----

  licenseCanon: protectedProcedure
    .input(
      z.object({
        submissionId: z.string(),
        fee: z.string(), // wei — accepted for client compatibility; ignored as the charged amount
        txHash: z.string(),
        chainId: z.number().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { onBehalfOfUid, ...licenseInput } = input;
      const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'marketplace');

      if (!ctx.user.address) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Connected wallet required to license canon',
        });
      }

      try {
        if (BigInt(licenseInput.fee) <= 0n) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Canon license fee must be greater than zero',
          });
        }
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Canon license fee must be greater than zero',
        });
      }

      const subDoc = await submissionsCol().doc(licenseInput.submissionId).get();
      if (!subDoc.exists) throw new Error('Submission not found');
      const sub = subDoc.data()!;
      if (sub.status !== 'ACCEPTED') throw new Error('Not accepted canon');

      // Block licensing of moderated content
      if (sub.contentId) {
        await assertContentOperable(sub.contentId);
        await assertCanonReadyForMonetization(sub.contentId);
      }

      const chainId = licenseInput.chainId ?? 11155111;
      const canonAddress = CanonMarketplace[String(chainId) as keyof typeof CanonMarketplace];
      if (!canonAddress) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `CanonMarketplace is not deployed on chain ${chainId}`,
        });
      }

      let onchainFeeWei: bigint | null = null;
      const onChainSubmissionId = sub.onChainSubmissionId;
      if (
        onChainSubmissionId === undefined ||
        onChainSubmissionId === null ||
        onChainSubmissionId === ''
      ) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Canon license requires an on-chain submission id',
        });
      }
      try {
        onchainFeeWei = (await getChainClient(chainId).readContract({
          address: canonAddress as `0x${string}`,
          abi: CANON_LICENSE_FEE_ABI,
          functionName: 'requiredLicenseFee',
          args: [BigInt(onChainSubmissionId)],
        })) as bigint;
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Could not read the on-chain canon license fee: ${err instanceof Error ? err.message : 'RPC error'}`,
        });
      }

      let feeWei: bigint;
      try {
        feeWei = resolveCanonLicenseFeeWei({
          onchainFeeWei,
          submissionFeeWei: sub.licenseFeeWei ?? sub.licenseFee,
        });
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : 'Canon license fee is not configured',
        });
      }
      if (feeWei <= 0n) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Canon license fee is not configured',
        });
      }

      try {
        await verifyAndClaimTx(
          licenseInput.txHash,
          `canon-license:${licenseInput.submissionId}`,
          actingUid,
          {
            expectedFrom: ctx.user.address,
            expectedTo: canonAddress,
            minValueWei: feeWei.toString(),
            chainId,
            assertReceipt: (receipt) => {
              if (
                !receiptHasCanonLicensed(receipt, {
                  contract: canonAddress,
                  submissionId: BigInt(onChainSubmissionId),
                  licensee: ctx.user.address!,
                })
              ) {
                throw new Error(
                  'Transaction did not license this canon submission for the authenticated wallet'
                );
              }
            },
          }
        );
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : 'Payment verification failed',
        });
      }

      const config = await getPlatformConfig();
      const feeBps = config.marketplacePlatformFeeBps;
      const { platformFeeWei, creatorReceivesWei } = splitCanonLicenseFee(feeWei, feeBps);
      const fee = feeWei.toString();

      const license = {
        submissionId: licenseInput.submissionId,
        licenseeUid: actingUid,
        licenseeAddress: ctx.user.address || null,
        creatorUid: sub.creatorUid || null,
        creatorAddress: sub.creatorAddress || null,
        fee,
        txHash: licenseInput.txHash,
        platformFeeBps: feeBps,
        platformFeeWei: platformFeeWei.toString(),
        creatorReceivesWei: creatorReceivesWei.toString(),
        grantedAt: new Date(),
      };

      const [licenseRef] = await Promise.all([
        canonLicensesCol().add(license),
        // Record the sale for platform revenue tracking
        marketplaceSalesCol().add({
          id: randomUUID(),
          type: 'canon_license',
          submissionId: input.submissionId,
          buyerUid: ctx.user.uid,
          sellerUid: sub.creatorUid || null,
          universeId: sub.universeId || null,
          grossWei: fee,
          platformFeeBps: feeBps,
          platformFeeWei: platformFeeWei.toString(),
          sellerReceivesWei: creatorReceivesWei.toString(),
          txHash: input.txHash,
          createdAt: new Date(),
        }),
      ]);

      return { id: licenseRef.id, ...license };
    }),

  // ---- Platform fee info ----

  getPlatformFee: publicProcedure.query(async () => {
    const config = await getPlatformConfig();
    return {
      feeBps: config.marketplacePlatformFeeBps,
      feePercent: bpsToFraction(config.marketplacePlatformFeeBps) * 100,
    };
  }),

  mySubmissions: protectedProcedure.query(async ({ ctx }) => {
    const snapshot = await submissionsCol()
      .where('creatorUid', '==', ctx.user.uid)
      .orderBy('createdAt', 'desc')
      .get();

    return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  }),
});
