/**
 * Universe (dynamic) handlers — events emitted from per-universe contract
 * instances spawned by the UniverseManager factory.
 * Events: NodeCreated, CanonChanged, EpisodeCanonized, MediaUpdated, TokenUpdated, AdminUpdated.
 *
 * Note: legacy `NodeCanonized` event is deprecated and never emitted in
 * current Universe contracts — listening for it would be silent data loss.
 */
import { parseAbiItem, getAddress } from 'viem';
import { db } from '../firestore.js';
import { logger } from '../logger.js';
import { runClaimedAggregateMutation, writeCreationDoc } from '../idempotency.js';
import {
  COLLECTIONS,
  scopedId,
  type Hex,
  type IndexerNode,
  type NodeCanonization,
  type NodeContent,
} from '../schema.js';
import type { Handler } from './types.js';
import { isAllowedCanonMediaUrl } from '../url-guard.js';

const nodeCreatedEvent = parseAbiItem(
  'event NodeCreated(uint256 indexed id, uint256 indexed previous, address indexed creator, bytes32 contentHash, bytes32 plotHash, string link, string plot)'
);
const canonChangedEvent = parseAbiItem(
  'event CanonChanged(uint256 indexed newCanonId, uint256 indexed previousCanonId, address canonizer)'
);
const episodeCanonizedEvent = parseAbiItem(
  'event EpisodeCanonized(bytes32 indexed episodeHash, uint256 indexed tipNodeId, address canonizer)'
);
const mediaUpdatedEvent = parseAbiItem(
  'event MediaUpdated(uint256 indexed nodeId, bytes32 contentHash, string link)'
);
const tokenUpdatedEvent = parseAbiItem('event TokenUpdated(address indexed token)');
const adminUpdatedEvent = parseAbiItem('event AdminUpdated(address indexed newAdmin)');

const nodeCreated: Handler<typeof nodeCreatedEvent> = {
  kind: 'Universe',
  event: 'NodeCreated',
  abi: nodeCreatedEvent,
  async run(ctx) {
    const universeAddress = ctx.address;
    const nodeId = Number(ctx.args.id);
    const compositeId = `${universeAddress}:${nodeId}`;
    const creator = getAddress(ctx.args.creator).toLowerCase() as Hex;

    const nodeDoc: IndexerNode = {
      id: compositeId,
      universeAddress,
      nodeId,
      previousNodeId: Number(ctx.args.previous),
      creator,
      createdAt: ctx.block.timestamp,
      contentHash: (ctx.args.contentHash as Hex) ?? null,
      plotHash: (ctx.args.plotHash as Hex) ?? null,
      _event: ctx.envelope,
    };
    await writeCreationDoc(
      db,
      db.collection(COLLECTIONS.nodes).doc(scopedId(ctx.envelope.chainId, compositeId)),
      nodeDoc
    );

    const contentDoc: NodeContent = {
      id: compositeId,
      contentHash: (ctx.args.contentHash as Hex) ?? null,
      plotHash: (ctx.args.plotHash as Hex) ?? null,
      videoLink: ctx.args.link,
      plot: ctx.args.plot,
      _event: ctx.envelope,
    };
    await writeCreationDoc(
      db,
      db.collection(COLLECTIONS.nodeContents).doc(scopedId(ctx.envelope.chainId, compositeId)),
      contentDoc
    );

    // Increment universe.nodeCount. Must transact — read-modify-write.
    const universeRef = db
      .collection(COLLECTIONS.universes)
      .doc(scopedId(ctx.envelope.chainId, universeAddress));
    await runClaimedAggregateMutation(
      db,
      `universe-node-count:${universeAddress}`,
      ctx.envelope,
      async (tx) => {
        const snap = await tx.get(universeRef);
        if (!snap.exists) return false;
        const current = snap.data() as { nodeCount: number };
        tx.update(universeRef, { nodeCount: current.nodeCount + 1 });
        return true;
      }
    );

    // Fun universes auto-canon every node so it surfaces on the cross-universe
    // landing rail without requiring a manual admin "Sync" or `publishAsCanon`
    // gesture. Monetized universes still go through the explicit on-chain
    // `setCanonForEpisode` + server `publishAsCanon` flow — landing real
    // estate for those is intentional, not a firehose of mints.
    if (ctx.envelope.unconfirmed) return;
    const cinematicSnap = await db.collection('cinematicUniverses').doc(universeAddress).get();
    if (!cinematicSnap.exists) return;
    const universeType = (cinematicSnap.data()?.universeType as string | undefined) ?? 'monetized';
    if (universeType !== 'fun') return;

    const videoLink = ctx.args.link;
    if (!videoLink) return;
    if (!isAllowedCanonMediaUrl(videoLink)) {
      logger.warn(
        { universeAddress, nodeId, videoLink },
        'skipping fun-universe auto-canon: node link failed URL allowlist/SSRF checks'
      );
      return;
    }

    const universeCreator = String(cinematicSnap.data()?.creator ?? '').toLowerCase();
    const universeCreatorUid = String(cinematicSnap.data()?.creatorUid ?? '').toLowerCase();
    const nodeCreator = creator.toLowerCase();
    if (nodeCreator !== universeCreator && nodeCreator !== universeCreatorUid) {
      logger.warn(
        { universeAddress, nodeId, creator },
        'skipping fun-universe auto-canon: node creator is not the universe owner'
      );
      return;
    }

    const plot = (ctx.args.plot || '').trim();
    const firstLine =
      plot
        .split(/[\n.!?]/)[0]
        ?.trim()
        .slice(0, 120) || '';
    const title = firstLine || `Episode ${nodeId}`;
    const createdAtIso = new Date(Number(ctx.block.timestamp) * 1000).toISOString();
    const episodeId = `auto-${ctx.envelope.chainId}-${universeAddress}-${nodeId}`;

    await writeCreationDoc(db, db.collection('episodes').doc(episodeId), {
      id: episodeId,
      universeId: universeAddress,
      title,
      description: plot,
      clips: [
        {
          nodeId: String(nodeId),
          label: title,
          videoUrl: videoLink,
          trimStart: 0,
          trimEnd: 0,
        },
      ],
      clipCount: 1,
      creatorId: creator,
      createdAt: createdAtIso,
      updatedAt: createdAtIso,
      exportUrl: null,
      isCanon: true,
      canonizedAt: createdAtIso,
      canonTipNodeId: null,
      canonTxHash: null,
      sourceNodeId: String(nodeId),
      sourceNodeIds: [String(nodeId)],
      sourceCreator: creator,
      sourceCreatedAt: Number(ctx.block.timestamp),
      indexerChainId: ctx.envelope.chainId,
      autoCanon: true,
    });
  },
};

const canonChanged: Handler<typeof canonChangedEvent> = {
  kind: 'Universe',
  event: 'CanonChanged',
  abi: canonChangedEvent,
  async run(ctx) {
    const universeAddress = ctx.address;
    const nodeId = Number(ctx.args.newCanonId);
    const id = `${universeAddress}:${nodeId}:${ctx.eventId}`;
    const doc: NodeCanonization = {
      id,
      universeAddress,
      nodeId,
      canonizer: getAddress(ctx.args.canonizer).toLowerCase() as Hex,
      timestamp: ctx.block.timestamp,
      _event: ctx.envelope,
    };
    ctx.batcher.set(
      db.collection(COLLECTIONS.nodeCanonizations).doc(scopedId(ctx.envelope.chainId, id)),
      doc
    );
  },
};

const episodeCanonized: Handler<typeof episodeCanonizedEvent> = {
  kind: 'Universe',
  event: 'EpisodeCanonized',
  abi: episodeCanonizedEvent,
  async run(ctx) {
    const universeAddress = ctx.address;
    const tipNodeId = Number(ctx.args.tipNodeId);
    const episodeHash = ctx.args.episodeHash as Hex;
    // Mirror onto the episodes collection (server uses the same hash) so the
    // off-chain mirror reflects on-chain canon authoritatively.
    ctx.batcher.set(
      db
        .collection(COLLECTIONS.episodeCanonizations)
        .doc(scopedId(ctx.envelope.chainId, `${universeAddress}:${episodeHash}`)),
      {
        id: `${universeAddress}:${episodeHash}`,
        universeAddress,
        episodeHash,
        tipNodeId,
        canonizer: getAddress(ctx.args.canonizer).toLowerCase() as Hex,
        timestamp: ctx.block.timestamp,
        _event: ctx.envelope,
      }
    );
  },
};

const mediaUpdated: Handler<typeof mediaUpdatedEvent> = {
  kind: 'Universe',
  event: 'MediaUpdated',
  abi: mediaUpdatedEvent,
  async run(ctx) {
    const universeAddress = ctx.address;
    const nodeId = Number(ctx.args.nodeId);
    const compositeId = `${universeAddress}:${nodeId}`;

    ctx.batcher.updateIfExists(
      db.collection(COLLECTIONS.nodeContents).doc(scopedId(ctx.envelope.chainId, compositeId)),
      {
        contentHash: ctx.args.contentHash,
        videoLink: ctx.args.link,
      }
    );
    ctx.batcher.updateIfExists(
      db.collection(COLLECTIONS.nodes).doc(scopedId(ctx.envelope.chainId, compositeId)),
      {
        contentHash: ctx.args.contentHash,
      }
    );
  },
};

const tokenUpdated: Handler<typeof tokenUpdatedEvent> = {
  kind: 'Universe',
  event: 'TokenUpdated',
  abi: tokenUpdatedEvent,
  async run(ctx) {
    const universeAddress = ctx.address;
    ctx.batcher.updateIfExists(
      db.collection(COLLECTIONS.universes).doc(scopedId(ctx.envelope.chainId, universeAddress)),
      {
        tokenAddress: getAddress(ctx.args.token).toLowerCase() as Hex,
      }
    );
  },
};

const adminUpdated: Handler<typeof adminUpdatedEvent> = {
  kind: 'Universe',
  event: 'AdminUpdated',
  abi: adminUpdatedEvent,
  async run(ctx) {
    // Informational — Universe schema has no admin field in Ponder, same here.
    logger.debug(
      { universeAddress: ctx.address, newAdmin: ctx.args.newAdmin },
      'Universe admin updated'
    );
  },
};

export const universeHandlers: Handler[] = [
  nodeCreated as unknown as Handler,
  canonChanged as unknown as Handler,
  episodeCanonized as unknown as Handler,
  mediaUpdated as unknown as Handler,
  tokenUpdated as unknown as Handler,
  adminUpdated as unknown as Handler,
];
