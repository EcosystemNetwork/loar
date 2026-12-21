/**
 * Public entry point for the LLM (text model) catalog: the registry, the
 * router, and dispatch helpers that call a model with automatic fallback.
 */
export * from './types';
export {
  LLM_MODELS,
  FIAT_MARGIN,
  LOAR_MARGIN,
  LOAR_TO_USD,
  getLlmModelById,
  getProviderPricePerMtok,
  getEnabledLlmModels,
  getVisibleLlmModels,
  getLlmModelIds,
} from './registry';
export { dispatchLlm, dispatchLlmWithFallback } from './dispatch';
export type {
  LlmDispatchInput,
  LlmDispatchResult,
  LlmFallbackResult,
  LlmMessage,
  LlmTool,
} from './dispatch';
export { routeLlmModel } from './router';
