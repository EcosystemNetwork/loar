# MFA checklist for admin and infrastructure accounts

> **DRAFT — pending owner approval.**  
> Completing this list is an owner action. This pull request does not change any live account, and it does not add application MFA.

Do **not** disable a sign-in method, revoke a recovery code, or rotate the last admin credential until a second path back in has been tested.

## Application admins (LOAR itself)

Repository search found **no** MFA, 2FA, or TOTP feature in LOAR application code. Sign-in today:

| Method | What the repo shows                                            |
| ------ | -------------------------------------------------------------- |
| Email  | 6-digit code, 5 minute TTL (`apps/server/src/routes/login.ts`) |
| Phone  | Phone number + password; reset uses a recovery email           |
| Google | Google ID token checked against Google keys                    |

There is therefore **nothing in the app to “turn on”** for admin MFA. Do not build a new auth system as part of this preparatory pack.

**Proposed enforcement until app MFA exists** (owner decision; not applied here):

1. Put only Google-backed accounts on `ADMIN_ADDRESSES`, **or** keep email/phone admins and require MFA on the mailbox or Google account that can receive their codes.
2. On each Google account used for LOAR admin sign-in, turn on Google 2-Step Verification.
3. Keep at least one break-glass admin who can still sign in after a phone or laptop is lost.
4. After any allowlist change, confirm one trusted admin can still open `/admin/ops` **before** removing the previous admin. [secrets-rotation.md](../secrets-rotation.md) already warns that lockout is the failure mode.

Email one-time codes are not a substitute for MFA on the mailbox that receives them.

## Checklist

Record yes/no privately. Do not paste recovery codes, phone numbers, or personal emails into this repository.

### Source and deploy

- [ ] GitHub `EcosystemNetwork` (only admin): MFA on; recovery codes stored offline
- [ ] GitHub write collaborators: ask each person to enable MFA; GitHub can require 2FA only after the owner decides the lockout risk
- [ ] GitHub Actions secrets: only admins can change them (verify in repo settings)
- [ ] Railway production project: MFA on every member who can read env or deploy
- [ ] Netlify site for `loar.fun`: MFA on every member who can change env or deploys
- [ ] Expo / EAS account used for mobile builds: MFA on

### Data stores

- [ ] Google / Firebase / GCP project that holds Firestore and Storage: MFA on every owner and editor
- [ ] Backup bucket access: same Google accounts, MFA on
- [ ] MongoDB Atlas account used for `MONGODB_MODEL_API_KEY`: MFA on (embeddings API; no database URI is in this repo)
- [ ] Redis on Railway: covered by Railway MFA; password rotated per secrets runbook if leaked

### Safety, email, and monitoring

- [ ] Resend: MFA on
- [ ] Sentry org: MFA on
- [ ] PostHog: MFA on, if the project is in use
- [ ] Slack workspace that receives ops webhooks: MFA on
- [ ] Grafana / Prometheus host, if one is actually deployed: MFA on (**unverified** whether it is live)
- [ ] PhotoDNA / Microsoft account: MFA on, if used
- [ ] Hive console: MFA on, if used

### Storage and AI vendors

For each vendor console the owner actually uses (see [vendor-management.md](./vendor-management.md)): Pinata, Lighthouse, fal, Google AI, OpenAI, ByteDance, and the others on that inventory.

- [ ] MFA on
- [ ] API keys scoped where the vendor allows
- [ ] Unused keys revoked

### Domain and packages

- [ ] Domain registrar and DNS for `loar.fun`: MFA on (**registrar unverified** in repo)
- [ ] npm account that can publish `@loar/mcp-server`: 2FA on; [mcp-publish-runbook.md](../mcp-publish-runbook.md) already recommends `npm profile enable-2fa auth-and-writes`

## What this PR will not do

- Enable MFA on any live account
- Change `ADMIN_ADDRESSES`
- Disable email, phone, or Google sign-in
- Add TOTP to the LOAR app

## Approval

| Role  | Name | Date | Decision |
| ----- | ---- | ---- | -------- |
| Owner |      |      | Pending  |
