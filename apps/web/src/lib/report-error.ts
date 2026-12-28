/**
 * Report an error that a React or router error boundary already caught.
 * Those never reach window.onerror, so Sentry cannot see them by itself.
 * Loads Sentry on demand to keep it off the boot path; no-op without a DSN.
 */
export function reportError(error: unknown, extra?: Record<string, unknown>) {
  if (!import.meta.env.VITE_SENTRY_DSN) return;
  void import('./sentry')
    .then(({ captureException }) => captureException(error, { extra }))
    .catch(() => {
      // Sentry chunk blocked or offline — nothing useful left to do.
    });
}
