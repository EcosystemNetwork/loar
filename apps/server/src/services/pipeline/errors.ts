/**
 * Errors raised by the headless studio pipeline. The tRPC router maps
 * `code` onto a TRPCError so callers see a normal API error.
 */
export type PipelineCode =
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'BAD_REQUEST'
  | 'UNPROCESSABLE_CONTENT'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_SERVER_ERROR';

export class PipelineError extends Error {
  constructor(
    public readonly code: PipelineCode,
    message: string
  ) {
    super(message);
    this.name = 'PipelineError';
  }
}
