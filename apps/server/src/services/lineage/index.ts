/**
 * Public entry point for asset lineage: records who created, edited or
 * remixed each asset (the `assetEvents` collection) and verifies remix parents.
 */
export * from './types';
export {
  recordAssetEvent,
  recordAssetEventAsync,
  recordRemixAwareEventAsync,
  verifyRemixParent,
  ASSET_EVENTS_COLLECTION,
} from './record';
