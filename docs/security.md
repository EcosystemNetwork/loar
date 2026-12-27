# Security

How LOAR protects accounts, content and payments. For who can do what, see [trust-model.md](./trust-model.md). To report a problem, see [SECURITY.md](../SECURITY.md).

## Sign-in and sessions

- Sign-in is a 6-digit code by email or phone, or a Google ID token checked against Google's keys. Codes last 5 minutes, and each contact can be sent 3 codes per 15 minutes. Start and verify routes also have per-IP limits.
- Sessions are signed tokens that last 24 hours and are refreshed while in use, up to an absolute limit. Signing out revokes the token on the server.
- The web keeps the session in an HTTP-only cookie. Mobile sends it as a bearer token.
- Admin access is a list of account IDs in `ADMIN_ADDRESSES`, checked on the server.

## API keys

- Keys are stored as SHA-256 hashes and shown once. Each has scopes and a rate limit.
- Hosted MCP keys get creative scopes only, unless the user asks for more.

## Secrets and provider keys

- Users' own provider keys are encrypted at rest with AES-256-GCM, with an optional KMS key (`PROVIDER_KEY_KMS_KEY_ID`).
- Provider, storage, email, SMS and Stripe keys stay on the server. Nothing secret goes in a `VITE_` or `EXPO_PUBLIC_` variable.
- Rotation steps: [secrets-rotation.md](./secrets-rotation.md).

## Payments

- Cards go through Stripe Checkout. LOAR never sees card numbers.
- Credits and plans are granted from signed Stripe webhooks, and each payment is counted once.
- Paid generation reserves credits first, then settles on the real cost and returns the rest if the job fails.

## Content safety

- Uploads and generated images are scanned for known abuse material before they are stored. Production needs PhotoDNA or Hive.
- Takedown, counter-notice and audit log: [prd-moderation-rights-ops.md](./prd-moderation-rights-ops.md).
- URLs supplied by users are checked before the server fetches them, so they cannot reach internal addresses.

## Checks that run in CI

- Type check, lint and tests on every pull request ([ci.yml](../.github/workflows/ci.yml))
- Secret scanning and dependency audit ([security.yml](../.github/workflows/security.yml))
