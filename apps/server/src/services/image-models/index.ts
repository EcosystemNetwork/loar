/**
 * Public entry point for the image model catalog: the registry and the router
 * that picks a model per task, validates manual picks and tracks provider
 * health.
 */
export * from './types';
export {
  IMAGE_MODELS,
  getImageModelById,
  getEnabledImageModels,
  getVisibleImageModels,
  getImageModelsForTask,
  getImageModelIds,
} from './registry';
export {
  routeImageModel,
  validateImageModelSelection,
  markImageProviderUnhealthy,
  markImageProviderHealthy,
} from './router';
