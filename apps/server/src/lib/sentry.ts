/**
 * Sentry error monitoring — initializes only when SENTRY_DSN is set.
 * Import this module early (after dotenv) to capture errors globally.
 *
 * Privacy: requests to this server carry session tokens, users' own provider
 * API keys, prompts and emails. `dataCollection` turns off everything the SDK
 * would attach from them, and `scrub` covers what our own code puts into error
 * messages, logs and `extra`.
 */
import * as Sentry from '@sentry/node';
import { redactSecrets } from './redact-secrets';

const dsn = process.env.SENTRY_DSN;
const isProduction = process.env.NODE_ENV === 'production';

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// tRPC GET inputs travel in the query string, and the access log prints full paths.
const QUERY = /(\/[^\s?"']*)\?[^\s"']+/g;

/** Redact keys, tokens and email addresses in every string of a JSON-like value, and drop URL query strings. */
export function scrub<T>(value: T, depth = 0): T {
  if (typeof value === 'string') {
    return redactSecrets(value).replace(QUERY, '$1?[query]').replace(EMAIL, '[email]') as T;
  }
  if (depth > 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1)) as T;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, depth + 1)])) as T;
}

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV || 'development',
    // Railway sets RAILWAY_GIT_COMMIT_SHA on every deploy.
    release: process.env.SENTRY_RELEASE || process.env.RAILWAY_GIT_COMMIT_SHA || undefined,
    tracesSampleRate: isProduction ? 0.1 : 1.0,
    enableLogs: true,
    // Any field omitted here defaults to ON, so list them all.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false, // tRPC puts query inputs in the URL
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      stackFrameVariables: false,
    },
    integrations: [Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] })],
    beforeSend(event) {
      event.message = scrub(event.message);
      event.exception = scrub(event.exception);
      event.extra = scrub(event.extra);
      event.breadcrumbs = scrub(event.breadcrumbs);
      return event;
    },
    beforeSendLog(log) {
      return { ...log, message: scrub(log.message), attributes: scrub(log.attributes) };
    },
  });
  console.log(`[sentry] Initialized (env=${process.env.NODE_ENV})`);
} else {
  console.log('[sentry] SENTRY_DSN not set — error reporting disabled');
}

export const captureException = Sentry.captureException.bind(Sentry);
export const captureMessage = Sentry.captureMessage.bind(Sentry);
/** Send anything still buffered. Call before exiting the process. */
export const flushSentry = () => Sentry.flush(2000);

/** Whether Sentry is active (DSN was provided). */
export const sentryEnabled = Boolean(dsn);
