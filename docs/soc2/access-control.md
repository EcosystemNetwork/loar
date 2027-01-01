# Access Control Policy

> **DRAFT — pending owner approval.**  
> Not a statement of SOC 2 compliance. Items marked **Proposed** are not in force until the owner adopts them.

**Policy owner:** LOAR owner  
**Review cadence (proposed):** every 6 months, and after any personnel or vendor change  
**Related:** [trust model](../trust-model.md), [security overview](../security.md), [secrets rotation](../secrets-rotation.md), [MFA checklist](./mfa-checklist.md)

## 1. Purpose

Limit access to LOAR systems and data to people and services that need it, and keep a record of who can do what.

## 2. Scope

This draft covers:

- The public GitHub repository `EcosystemNetwork/loar`
- Production hosting named in repository docs: Netlify (`loar.fun`), Railway (`api.loar.fun`, `mcp.loar.fun`)
- Data stores named in repository docs: Firestore, Firebase Storage, Redis on Railway
- Application admin access (`ADMIN_ADDRESSES`)
- Vendor consoles listed in [vendor-management.md](./vendor-management.md)

Canon-memory vectors live in Firestore (`canonEmbeddings`). MongoDB Atlas is used as an embeddings API (`MONGODB_MODEL_API_KEY`), not as a database URI in this repository.

## 3. Current access model (from the repository and GitHub)

These facts were true when this draft was written. Re-check them before treating them as current.

| Surface                                  | What the repo / GitHub shows                                                                                     | Status                                                            |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| GitHub admin                             | `EcosystemNetwork` is the only admin                                                                             | In repo / GitHub                                                  |
| GitHub write                             | Five other accounts have write: `MikailR`, `TheMasterClaw`, `Principursa`, `madschristensen99`, `emmanuelakwasi` | GitHub                                                            |
| Recent pull requests                     | The last 40 PRs were authored by `EcosystemNetwork`                                                              | GitHub                                                            |
| `main` protection                        | No ruleset is committed or applied by this pack                                                                  | Gap until the owner imports [the ruleset](./branch-protection.md) |
| App admins                               | Server env `ADMIN_ADDRESSES` (and legacy `ADMIN_WALLET`); production refuses to boot with an empty list          | In repo (`apps/server/src/lib/env.ts`)                            |
| App admin UI hint                        | `VITE_ADMIN_ADDRESSES` only controls whether the toolbar is shown; the server enforces the allowlist             | In repo                                                           |
| Direct Firestore / Storage client access | Rules deny all client reads and writes; the server uses the Admin SDK                                            | In repo (`firestore.rules`, `storage.rules`)                      |
| Session                                  | Signed token, 24h TTL, server-side revoke on sign-out                                                            | In repo ([security.md](../security.md))                           |
| App MFA / TOTP                           | No MFA, 2FA, or TOTP capability exists in application code                                                       | Gap — see [mfa-checklist.md](./mfa-checklist.md)                  |

Who can open Railway, Netlify, Firebase, and vendor consoles is **unverified**. Those memberships are not stored in this repository.

## 4. Policy statements (proposed)

### 4.1 Least privilege

- Grant the minimum GitHub role needed. Write access is enough to push branches; it is not admin.
- Keep a single GitHub admin unless a second trusted admin is named in writing.
- Application admin rights stay on `ADMIN_ADDRESSES`. Do not put admin IDs only in `VITE_ADMIN_ADDRESSES`.
- Production service-account keys stay in the host secret store, never in git.

### 4.2 Unique accounts

- Each person uses their own GitHub, hosting, and vendor login.
- Shared passwords are not used. Shared Slack webhooks and project tokens are service credentials, stored as secrets, and rotated per [secrets-rotation.md](../secrets-rotation.md).

### 4.3 Authentication

- Infrastructure and vendor accounts use MFA. See [mfa-checklist.md](./mfa-checklist.md).
- LOAR application sign-in today is email one-time code, phone + password, or Google. There is no application MFA to enforce yet. Do not disable a working admin sign-in method until a recovery path has been tested.

### 4.4 Change control (proposed)

- Changes to `main` go through a pull request.
- Required checks are only those that run on every pull request: `CI Gate`, `Dependency Audit`, and `Secrets Scan (gitleaks)`.
- The owner bypasses review requirements only when merging a pull request, because GitHub does not allow self-approval and the owner authors current PRs. See [branch-protection.md](./branch-protection.md).

### 4.5 Access reviews (proposed)

Every 6 months the owner records:

1. GitHub collaborators and roles
2. Railway, Netlify, Firebase/GCP, and Redis access
3. `ADMIN_ADDRESSES` membership
4. Vendor console users for each inventory row marked in use

Remove access the same day a person no longer needs it. Rotate secrets that person could have seen, following [secrets-rotation.md](../secrets-rotation.md).

### 4.6 Secrets

Follow [secrets-rotation.md](../secrets-rotation.md). CI already runs gitleaks on pushes and pull requests (**In repo**, `.github/workflows/security.yml`).

## 5. Exceptions

The owner may approve a time-boxed exception in writing (issue or private ops log). Exceptions expire in 30 days unless renewed.

## 6. Approval

| Role  | Name | Date | Decision |
| ----- | ---- | ---- | -------- |
| Owner |      |      | Pending  |
