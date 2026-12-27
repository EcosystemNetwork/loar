/**
 * NFT Router — Episode and Character NFT management
 *
 * Content lifecycle:
 *   1. Content lives in Firebase galleries (fast, cheap, mutable)
 *   2. User decides to mint → `mintContent` pins to IPFS, creates NFT listing
 *   3. Minted content is permanent on-chain, sellable in the store
 *   4. Canon-minted content in a universe becomes immutable (governance-locked)
 *
 * Purchase flow:
 *   - Buyer calls `purchaseEpisode` with txHash of on-chain mint TX
 *   - Server verifies the TX receipt (success, correct contract, correct value)
 *   - Records the mint and increments the sold counter
 *   - For character NFTs: `purchaseCharacterNFT` follows the same pattern
 */
import { protectedProcedure, publicProcedure, requirePermission, router } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { sepolia } from 'viem/chains';
import { getStorageManager } from '../../services/storage';
import { throwApiError } from '../../lib/errors';
import { recordRevenueEvent } from '../../services/revenue-recorder';
import { resolveActingUid } from '../../services/agentAuth';
import { verifyAndClaimTx, receiptHasMintTo } from '../../services/tx-verify';
import {
  EpisodeEditionCollection,
  CharacterNFT,
  type EpisodeEditionCollectionChainId,
  type CharacterNFTChainId,
} from '@loar/abis/addresses';
import {
  assertContentOperable,
  assertContentHashOperable,
  assertCanonReadyForMonetization,
} from '../../lib/content-status';
import { assertFeatureEnabledOrForbidden } from '../../lib/feature-guards';
import { isUniverseAdmin } from '../../lib/safe-admin';
import { trackQuests } from '../../services/quest-tracker';

// On-chain TX verification (receipt fetch + from/to/value binding + dedup) is
// delegated to verifyAndClaimTx, which owns the {1, 11155111} chain allowlist.

const episodesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('episodeNFTs');
};
const characterNFTsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('characterNFTs');
};
const nftMintsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('nftMints');
};
const contentCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('content');
};

/** Pull an IPFS CID out of `ipfs://<cid>` or any `https://host[/prefix]/ipfs/<cid>` URL. */
function extractIpfsCid(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null;
  const m =
    url.match(/^ipfs:\/\/(?:ipfs\/)?([A-Za-z0-9]{46,})/) ||
    url.match(/^https?:\/\/[^/]+(?:\/[^?#]*)?\/ipfs\/([A-Za-z0-9]{46,})(?:[/?#]|$)/);
  return m ? m[1] : null;
}

/** Episode listings sell a universe's episodes, so only its admin may create them. */
async function assertCanListEpisodes(universeId: string, callerAddress: string): Promise<void> {
  if (await isUniverseAdmin(universeId, callerAddress)) return;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message: 'Only the universe admin can create episode NFT listings',
  });
}

/** A hash with a known content record must not belong to another universe. */
async function assertHashInUniverse(contentHash: string, universeId: string): Promise<void> {
  const hashed = await contentCol().where('contentHash', '==', contentHash).limit(1).get();
  const contentUniverse = hashed.docs[0]?.data().universeId;
  if (contentUniverse && String(contentUniverse).toLowerCase() !== universeId.toLowerCase()) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Content does not belong to the supplied universe',
    });
  }
}

export const nftRouter = router({
  // ---- Mint Content as NFT (Firebase → IPFS → Listing) ----

  /**
   * Mint any gallery content as an NFT.
   * 1. Pins content to IPFS for permanent storage
   * 2. Creates an NFT listing ready for on-chain minting
   * 3. Marks the content record as minted (immutable media)
   */
  mintContent: protectedProcedure
    .use(requirePermission('marketplace.list'))
    .input(
      z.object({
        /** ID of the content item in the gallery (Firebase content collection) */
        contentId: z.string(),
        /** Mint price in wei (string for BigInt safety) */
        mintPrice: z.string().default('0'),
        /** Max supply (0 = unlimited) */
        maxSupply: z.number().default(0),
        /** Royalty basis points (default 5%) */
        royaltyBps: z.number().min(0).max(10000).default(500),
        /** Optional universe to associate with */
        universeId: z.string().optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertFeatureEnabledOrForbidden('minting');

      try {
        const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'nft');

        // Block minting of moderated content
        await assertContentOperable(input.contentId);
        // For monetized universes, require at least one canon episode before
        // any content from the universe can be minted.
        await assertCanonReadyForMonetization(input.contentId);

        // 1. Load the content from gallery
        const contentRef = contentCol().doc(input.contentId);
        const contentDoc = await contentRef.get();
        if (!contentDoc.exists) throwApiError('NOT_FOUND', 'Content not found in gallery');
        const content = contentDoc.data()!;

        if (content.creatorUid !== actingUid) {
          throwApiError('FORBIDDEN', 'Only the creator can mint their content');
        }

        if (content.mintedAsNft) {
          throwApiError('CONFLICT', 'Content has already been minted as an NFT');
        }

        // 2. Pin to IPFS for permanent on-chain storage
        const manager = getStorageManager();
        let ipfsCid: string;
        let ipfsUrl: string;

        // Media already addressed by an IPFS CID (e.g. the GCS mirror
        // storage.googleapis.com/loar-db-ipfs/ipfs/<cid>, media.loar.fun/ipfs/<cid>,
        // or ipfs://<cid>) is content-addressed already — reuse the CID instead
        // of re-pinning, which fails now that Pinata has been retired.
        const existingCid =
          (typeof content.ipfsCid === 'string' && content.ipfsCid) ||
          extractIpfsCid(content.mediaUrl);
        if (existingCid) {
          ipfsCid = existingCid;
          ipfsUrl =
            typeof content.mediaUrl === 'string' && /^https?:\/\//.test(content.mediaUrl)
              ? content.mediaUrl
              : `ipfs://${existingCid}`;
        } else if (content.contentHash) {
          // Content was uploaded via StorageManager — pin existing hash
          const pinResult = await manager.pinToIPFS(content.contentHash);
          ipfsCid = pinResult.cid;
          ipfsUrl = pinResult.url;
        } else if (content.mediaUrl) {
          // Content has a media URL but no storage hash — upload to IPFS directly
          const manifest = await manager.uploadFromUrl(content.mediaUrl);
          const ipfsUpload = manifest.uploads.find(
            (u) => u.provider === 'pinata' || u.provider === 'lighthouse'
          );
          if (ipfsUpload) {
            ipfsCid = ipfsUpload.contentId;
            ipfsUrl = ipfsUpload.url;
          } else {
            // IPFS wasn't in primary chain, pin explicitly
            const pinResult = await manager.pinToIPFS(manifest.contentHash);
            ipfsCid = pinResult.cid;
            ipfsUrl = pinResult.url;
          }
        } else {
          throwApiError('BAD_REQUEST', 'Content has no media to mint');
        }

        // 3. Build NFT metadata URI (points to IPFS)
        const metadataURI = ipfsUrl;

        // 4. Create the NFT listing
        const now = new Date();
        const nftData = {
          contentId: input.contentId,
          universeId: input.universeId || content.universeId || null,
          contentHash: content.contentHash || null,
          ipfsCid,
          ipfsUrl,
          title: content.title,
          description: content.description || '',
          mediaUrl: ipfsUrl, // Permanent IPFS URL
          thumbnailUrl: content.thumbnailUrl || null,
          mediaType: content.mediaType || 'image',
          metadataURI,
          mintPrice: input.mintPrice,
          maxSupply: input.maxSupply,
          royaltyBps: input.royaltyBps,
          creatorUid: ctx.user.uid,
          creatorAddress: ctx.user.address || null,
          minted: 0,
          active: true,
          createdAt: now,
          updatedAt: now,
        };

        const nftRef = await episodesCol().add(nftData);

        // 5. Mark the gallery content as minted (media becomes immutable)
        await contentRef.update({
          mintedAsNft: true,
          nftListingId: nftRef.id,
          ipfsCid,
          ipfsUrl,
          mintedAt: now,
          updatedAt: now,
        });

        trackQuests(ctx.user.uid, [{ questId: 'mint_nft' }]);
        return {
          ...nftData,
          nftListingId: nftRef.id,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('Error in mintContent:', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Operation failed',
          cause: error,
        });
      }
    }),

  // ---- Episode NFTs ----

  createEpisodeListing: protectedProcedure
    .input(
      z.object({
        universeId: z.string(),
        nodeId: z.number(),
        contentHash: z.string(),
        title: z.string(),
        description: z.string(),
        mediaUrl: z.string(),
        thumbnailUrl: z.string().optional(),
        mintPrice: z.string(), // wei as string
        maxSupply: z.number().default(0), // 0 = unlimited
        royaltyBps: z.number().default(500), // 5% default
        metadataURI: z.string(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { onBehalfOfUid, ...episodeInput } = input;
      const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'nft');

      const callerAddress = ctx.user.address || ctx.user.uid;
      await assertCanListEpisodes(episodeInput.universeId, callerAddress);
      await assertHashInUniverse(episodeInput.contentHash, episodeInput.universeId);

      // SRV-2: episode NFT listings set a mintPrice, so this is a monetizing
      // mutation. The listing is keyed by contentHash (not contentId); resolve
      // via the hash helper which no-ops if there's no off-chain content doc.
      await assertContentHashOperable(episodeInput.contentHash);

      const episodeData = {
        ...episodeInput,
        creatorUid: actingUid,
        creatorAddress: ctx.user.address || null,
        minted: 0,
        active: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const ref = await episodesCol().add(episodeData);
      return { id: ref.id, ...episodeData };
    }),

  /**
   * Batch-create multiple episode listings in one round-trip. Uses a single
   * Firestore batch write for atomicity — either all listings are created or
   * none are, preventing half-finished drops.
   */
  batchCreateEpisodeListing: protectedProcedure
    .input(
      z.object({
        universeId: z.string(),
        episodes: z
          .array(
            z.object({
              nodeId: z.number(),
              contentHash: z.string(),
              title: z.string().min(1).max(200),
              description: z.string().max(2000).default(''),
              mediaUrl: z.string().url(),
              thumbnailUrl: z.string().url().optional(),
              mintPrice: z.string(),
              maxSupply: z.number().default(0),
              royaltyBps: z.number().default(500),
              metadataURI: z.string(),
            })
          )
          .min(1)
          .max(50),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throw new Error('Firebase is not configured');

      const { actingUid } = await resolveActingUid(ctx.user.uid, input.onBehalfOfUid, 'nft');

      await assertCanListEpisodes(input.universeId, ctx.user.address || ctx.user.uid);
      await Promise.all(
        input.episodes.map((ep) => assertHashInUniverse(ep.contentHash, input.universeId))
      );

      // SRV-2: gate every episode in the batch on its content status. Do
      // these in parallel so a 50-episode drop stays responsive — total
      // work is one Firestore read per unique contentHash.
      await Promise.all(input.episodes.map((ep) => assertContentHashOperable(ep.contentHash)));

      const batch = db.batch();
      const now = new Date();
      const created: { id: string; nodeId: number; title: string }[] = [];

      for (const ep of input.episodes) {
        const ref = episodesCol().doc();
        batch.set(ref, {
          ...ep,
          universeId: input.universeId,
          creatorUid: actingUid,
          creatorAddress: ctx.user.address || null,
          minted: 0,
          active: true,
          createdAt: now,
          updatedAt: now,
        });
        created.push({ id: ref.id, nodeId: ep.nodeId, title: ep.title });
      }

      await batch.commit();
      return { ok: true, count: created.length, created };
    }),

  recordMint: protectedProcedure
    .input(
      z.object({
        episodeId: z.string(),
        tokenId: z.number(),
        txHash: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const epRef = episodesCol().doc(input.episodeId);
      const epDoc = await epRef.get();
      if (!epDoc.exists) throw new Error('Episode not found');
      const ep = epDoc.data()!;
      if (!ep.active) throw new Error('Episode is not active');
      if (ep.maxSupply > 0 && (ep.minted || 0) >= ep.maxSupply) {
        throw new Error('Sold out');
      }

      // Bind the on-chain mint tx: the authenticated buyer must be the
      // tx.from and the paid value must meet the episode's recorded
      // mintPrice. Without this, any signed-in user could inflate the
      // `minted` counter past maxSupply and brick legitimate mints.
      if (!ctx.user.address) {
        throw new Error('Connected wallet required to record mint');
      }
      if (!ep.creatorAddress) {
        throw new Error('Episode is missing creator address');
      }
      const buyer = ctx.user.address;
      const { receipt } = await verifyAndClaimTx(
        input.txHash,
        `episode-mint:${input.episodeId}:${input.tokenId}`,
        ctx.user.uid,
        {
          expectedFrom: buyer,
          minValueWei: ep.mintPrice || '0',
          // The tx must actually mint `tokenId` to the caller — otherwise any
          // unrelated tx (free on Sepolia when mintPrice is 0) bumps `minted`
          // toward maxSupply (audit R4-5).
          assertReceipt: (r) => {
            if (!receiptHasMintTo(r, buyer, { tokenId: input.tokenId })) {
              throw new Error('Transaction did not mint this token to your wallet.');
            }
          },
        }
      );

      const price = String(ep.mintPrice ?? '0');
      const mintData = {
        episodeId: input.episodeId,
        tokenId: input.tokenId,
        txHash: input.txHash,
        price,
        buyerUid: ctx.user.uid,
        buyerAddress: ctx.user.address || null,
        mintedAt: new Date(),
        blockNumber: receipt?.blockNumber?.toString?.() ?? null,
      };

      await nftMintsCol().add(mintData);

      await epRef.update({
        minted: (ep.minted || 0) + 1,
        updatedAt: new Date(),
      });

      trackQuests(ctx.user.uid, [{ questId: 'mint_nft' }]);
      return { ok: true, mint: mintData };
    }),

  getEpisodesByUniverse: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input }) => {
      const snapshot = await episodesCol()
        .where('universeId', '==', input.universeId)
        .where('active', '==', true)
        .orderBy('createdAt', 'desc')
        .get();

      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }),

  getEpisode: publicProcedure.input(z.object({ id: z.string() })).query(async ({ input }) => {
    const doc = await episodesCol().doc(input.id).get();
    if (!doc.exists) return null;
    return { id: doc.id, ...doc.data() };
  }),

  deactivateEpisode: protectedProcedure
    .input(z.object({ episodeId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const ref = episodesCol().doc(input.episodeId);
      const doc = await ref.get();
      if (!doc.exists) throw new Error('Episode not found');
      if (doc.data()?.creatorUid !== ctx.user.uid) throw new Error('Not authorized');

      await ref.update({ active: false, updatedAt: new Date() });
      return { ok: true };
    }),

  // ---- Character NFTs ----

  createCharacterNFT: protectedProcedure
    .input(
      z.object({
        universeId: z.string(),
        name: z.string(),
        description: z.string(),
        imageUrl: z.string(),
        visualHash: z.string(),
        metadataURI: z.string(),
        traits: z.record(z.string(), z.string()).optional(),
        onBehalfOfUid: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        const { onBehalfOfUid, ...characterInput } = input;
        const { actingUid } = await resolveActingUid(ctx.user.uid, onBehalfOfUid, 'nft');

        const callerAddress = ctx.user.address || ctx.user.uid;
        if (!(await isUniverseAdmin(characterInput.universeId, callerAddress))) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Only the universe admin can create character NFT listings',
          });
        }

        // Check for duplicate character name in universe
        const existing = await characterNFTsCol()
          .where('universeId', '==', characterInput.universeId)
          .where('name', '==', characterInput.name)
          .get();

        if (!existing.empty) throw new Error('Character already exists in this universe');

        const characterData = {
          ...characterInput,
          creatorUid: actingUid,
          creatorAddress: ctx.user.address || null,
          appearanceCount: 0,
          accumulatedRoyalties: '0',
          active: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        const ref = await characterNFTsCol().add(characterData);
        return { id: ref.id, ...characterData };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('Error in createCharacterNFT:', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Operation failed',
          cause: error,
        });
      }
    }),

  recordAppearance: protectedProcedure
    .input(
      z.object({
        characterId: z.string(),
        episodeId: z.string(),
        reward: z.string(), // wei
      })
    )
    .mutation(async ({ input, ctx }) => {
      const ref = characterNFTsCol().doc(input.characterId);
      const doc = await ref.get();
      if (!doc.exists) throw new Error('Character not found');

      // Only the episode owner AND character owner may record an appearance.
      // Without this check any signed-in user could inflate another user's
      // character accumulatedRoyalties by arbitrary wei.
      const epDoc = await episodesCol().doc(input.episodeId).get();
      if (!epDoc.exists) throw new Error('Episode not found');
      const caller = ctx.user.uid;
      if (doc.data()?.creatorUid !== caller) {
        throw new Error('Only the character creator can record appearances');
      }
      if (epDoc.data()?.creatorUid !== caller) {
        throw new Error('Only the episode creator can record appearances');
      }

      const data = doc.data()!;
      await ref.update({
        appearanceCount: (data.appearanceCount || 0) + 1,
        accumulatedRoyalties: (
          BigInt(data.accumulatedRoyalties || '0') + BigInt(input.reward)
        ).toString(),
        updatedAt: new Date(),
      });

      return { ok: true };
    }),

  getCharactersByUniverse: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input }) => {
      const snapshot = await characterNFTsCol()
        .where('universeId', '==', input.universeId)
        .where('active', '==', true)
        .orderBy('appearanceCount', 'desc')
        .get();

      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }),

  // ---- Purchase / Mint with on-chain verification ----

  /**
   * Purchase (mint) an episode NFT.
   * Buyer submits the txHash of their on-chain mint TX.
   * Server verifies the TX succeeded, records the mint, and auto-records revenue.
   */
  purchaseEpisode: protectedProcedure
    .input(
      z.object({
        episodeId: z.string(),
        txHash: z.string(),
        chainId: z.number().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user.address) {
        throwApiError('BAD_REQUEST', 'Connected wallet required to purchase an episode');
      }

      // Load the episode first to learn the required mint price (bound below).
      const epRef = episodesCol().doc(input.episodeId);
      const epDocPre = await epRef.get();
      if (!epDocPre.exists) throwApiError('NOT_FOUND', 'Episode not found');
      const episodePre = epDocPre.data()!;
      if (!episodePre.active) throwApiError('BAD_REQUEST', 'Episode is not active');
      if (episodePre.maxSupply > 0 && episodePre.minted >= episodePre.maxSupply) {
        throwApiError('BAD_REQUEST', 'Sold out');
      }

      // Resolve the on-chain edition collection that the mint must target.
      const chainKey = String(input.chainId ?? sepolia.id) as EpisodeEditionCollectionChainId;
      const expectedTo = EpisodeEditionCollection[chainKey] as string | undefined;
      // No deployment on the requested chain → no recipient to bind against.
      // Passing expectedTo: undefined would silently skip the check (R4-5).
      if (!expectedTo)
        throwApiError('BAD_REQUEST', 'Episode editions are not deployed on this chain');

      // Bind the tx: sender must be the authenticated buyer, recipient must be
      // the episode edition collection, and value must cover the mint price.
      // verifyAndClaimTx also atomically claims the txHash (replay protection).
      const { receipt } = await verifyAndClaimTx(
        input.txHash,
        `nft:episode:${input.episodeId}`,
        ctx.user.uid,
        {
          expectedFrom: ctx.user.address,
          expectedTo,
          minValueWei: episodePre.mintPrice || '0',
          chainId: input.chainId,
        }
      );

      // Atomic: episode counter update + mint record in one transaction.
      // Dedup is owned by verifyAndClaimTx; this records the mint.
      const purchaseRef = nftMintsCol().doc(input.txHash);

      const result = await db.runTransaction(async (transaction) => {
        const epDoc = await transaction.get(epRef);
        if (!epDoc.exists) throw new Error('Episode not found');

        const episode = epDoc.data()!;
        if (!episode.active) throw new Error('Episode is not active');
        if (episode.maxSupply > 0 && episode.minted >= episode.maxSupply) {
          throw new Error('Sold out');
        }

        const now = new Date();
        const tokenId = (episode.minted || 0) + 1;
        const mintData = {
          episodeId: input.episodeId,
          tokenId,
          txHash: input.txHash,
          price: episode.mintPrice,
          buyerUid: ctx.user.uid,
          buyerAddress: ctx.user.address || null,
          mintedAt: now,
          blockNumber: receipt?.blockNumber?.toString?.() ?? null,
        };

        transaction.set(purchaseRef, mintData);
        transaction.update(epRef, {
          minted: tokenId,
          updatedAt: now,
        });

        return { tokenId, mintData, episode };
      });

      // Auto-record revenue for the creator (fire-and-forget, outside transaction)
      recordRevenueEvent({
        creatorUid: result.episode.creatorUid,
        creatorAddress: result.episode.creatorAddress,
        source: 'nft_sales',
        amountWei: result.episode.mintPrice || '0',
        universeId: result.episode.universeId,
        metadata: { episodeId: input.episodeId, txHash: input.txHash },
      }).catch(() => {});

      return { ok: true, tokenId: result.tokenId, mint: result.mintData };
    }),

  /**
   * Purchase (mint) a character NFT edition.
   * Buyer submits the txHash of their on-chain mint TX.
   */
  purchaseCharacterNFT: protectedProcedure
    .input(
      z.object({
        characterId: z.string(),
        txHash: z.string(),
        price: z.string(),
        chainId: z.number().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user.address) {
        throwApiError('BAD_REQUEST', 'Connected wallet required to purchase a character NFT');
      }

      const charRef = characterNFTsCol().doc(input.characterId);
      const charDocPre = await charRef.get();
      if (!charDocPre.exists) throwApiError('NOT_FOUND', 'Character not found');
      const characterPre = charDocPre.data()!;
      if (!characterPre.active) throwApiError('BAD_REQUEST', 'Character is not active');

      // Resolve the on-chain CharacterNFT collection the mint must target.
      const chainKey = String(input.chainId ?? sepolia.id) as CharacterNFTChainId;
      const expectedTo = CharacterNFT[chainKey] as string | undefined;
      if (!expectedTo)
        throwApiError('BAD_REQUEST', 'Character NFTs are not deployed on this chain');
      const buyer = ctx.user.address;

      // Bind the tx: sender must be the authenticated buyer, recipient must be
      // the CharacterNFT collection, and value must cover the quoted price.
      // verifyAndClaimTx also atomically claims the txHash (replay protection).
      const { receipt, tx } = await verifyAndClaimTx(
        input.txHash,
        `nft:character:${input.characterId}`,
        ctx.user.uid,
        {
          expectedFrom: ctx.user.address,
          expectedTo,
          minValueWei: input.price || '0',
          chainId: input.chainId,
          // `price` is client-supplied, so value alone proves nothing: require
          // an actual mint from the CharacterNFT contract to the buyer (R4-5).
          assertReceipt: (r) => {
            if (!receiptHasMintTo(r, buyer, { contract: expectedTo })) {
              throw new Error('Transaction did not mint a character NFT to your wallet.');
            }
          },
        }
      );
      // Record what was actually paid, never the client's claimed price.
      const paidWei = BigInt(tx?.value ?? 0).toString();

      // Atomic: record the mint. Dedup is owned by verifyAndClaimTx.
      const purchaseRef = nftMintsCol().doc(input.txHash);

      const result = await db.runTransaction(async (transaction) => {
        const charDoc = await transaction.get(charRef);
        if (!charDoc.exists) throw new Error('Character not found');

        const character = charDoc.data()!;
        if (!character.active) throw new Error('Character is not active');

        const now = new Date();
        const mintData = {
          characterId: input.characterId,
          txHash: input.txHash,
          price: paidWei,
          buyerUid: ctx.user.uid,
          buyerAddress: ctx.user.address || null,
          mintedAt: now,
          blockNumber: receipt?.blockNumber?.toString?.() ?? null,
        };

        transaction.set(purchaseRef, mintData);

        return { mintData, character };
      });

      // Auto-record revenue for creator (fire-and-forget, outside transaction)
      recordRevenueEvent({
        creatorUid: result.character.creatorUid,
        creatorAddress: result.character.creatorAddress,
        source: 'nft_sales',
        amountWei: paidWei,
        universeId: result.character.universeId,
        metadata: { characterId: input.characterId, txHash: input.txHash },
      }).catch(() => {});

      return { ok: true, mint: result.mintData };
    }),

  getMyNFTs: protectedProcedure.query(async ({ ctx }) => {
    const [episodes, characters, mints] = await Promise.all([
      episodesCol().where('creatorUid', '==', ctx.user.uid).get(),
      characterNFTsCol().where('creatorUid', '==', ctx.user.uid).get(),
      nftMintsCol().where('buyerUid', '==', ctx.user.uid).get(),
    ]);

    return {
      createdEpisodes: episodes.docs.map((d) => ({ id: d.id, ...d.data() })),
      createdCharacters: characters.docs.map((d) => ({ id: d.id, ...d.data() })),
      mintedEpisodes: mints.docs.map((d) => ({ id: d.id, ...d.data() })),
    };
  }),
});
