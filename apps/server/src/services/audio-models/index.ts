/**
 * Public entry point for the audio (music / sound effects) model catalog: the model registry (IDs,
 * pricing margins, enabled/visible lists) and the router that picks a model,
 * validates manual picks and tracks provider health.
 */
export * from './types';
export {
  AUDIO_MODELS,
  FIAT_MARGIN,
  LOAR_MARGIN,
  LOAR_TO_USD,
  getModelById,
  getModelByFalId,
  getEnabledModels,
  getVisibleModels,
  getModelsForMode,
  getModelIds,
} from './registry';
export {
  routeModel,
  validateManualSelection,
  markProviderUnhealthy,
  markProviderHealthy,
} from './router';
