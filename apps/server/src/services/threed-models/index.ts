/**
 * Public entry point for the 3D model catalog (text/image-to-3D, rigging,
 * animation): registry and dispatch.
 */
export * from './types';
export {
  THREED_MODELS,
  FIAT_MARGIN,
  LOAR_MARGIN,
  LOAR_TO_USD,
  getThreedModelById,
  getEnabledThreedModels,
  getVisibleThreedModels,
  getThreedModelIds,
  getModelsByTask,
} from './registry';
export { dispatchThreed } from './dispatch';
export type { ThreedDispatchInput, ThreedDispatchResult } from './dispatch';
