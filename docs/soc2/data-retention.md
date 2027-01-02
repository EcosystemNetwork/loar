# Data Retention Policy

> **DRAFT — pending owner approval.**  
> Not a statement of SOC 2 compliance. Periods marked **Proposed** are not adopted. Periods marked **Unverified** appear in the public privacy policy or other docs, but this repository does not show a job that enforces them.

**Policy owner:** LOAR owner  
**Public notice today:** [privacy policy](../../apps/web/src/routes/privacy.tsx) (last updated 27 December 2026 on that page)  
**Related:** [disaster-recovery.md](../disaster-recovery.md), [configure-firestore-ttl.sh](../../scripts/configure-firestore-ttl.sh)

## 1. Purpose

Keep personal data and operational records only as long as needed for the product, security, and law, then delete or de-identify them.

## 2. Systems that hold data

| System                               | What the repo shows          | Backup coverage                                                                                                      |
| ------------------------------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Firestore                            | Primary application database | Export scripts exist (`firestore-backup.ts`, `backup-cron.ts`). Whether production cron is running is **unverified** |
| Firebase Storage                     | Server-side media fallback   | Disaster-recovery doc: **not** part of Firestore export                                                              |
| Pinata / Lighthouse                  | Content-addressed media      | Disaster-recovery doc: recover from CIDs in Firestore; pins may persist                                              |
| Redis                                | Queues, rate limits          | Ephemeral                                                                                                            |
| MongoDB Atlas model API              | Embeddings request/response  | Vectors stored in Firestore `canonEmbeddings`; vendor retention of API payloads is **unverified**                    |
| Sentry, PostHog, Slack, Railway logs | Observability                | Vendor defaults **unverified**                                                                                       |
| GitHub                               | Source and CI logs           | Public repo; CI artifacts have workflow `retention-days`                                                             |

## 3. Retention schedule

| Data                                                         | Public privacy policy today                                                                    | Repo enforcement                                                                                                                                                            | Draft rule                                                                                                                                                                              |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account profile (email, phone, Google subject, display name) | Kept while the account is active; profile data **may** be deleted on request after termination | No account-deletion route found in this draft’s search                                                                                                                      | **Proposed:** keep while active; delete or de-identify within 30 days of a verified deletion request, except records under legal hold                                                   |
| User content on LOAR infrastructure                          | Kept while the account is active                                                               | Soft-hide flags exist; hard-delete coverage **unverified**                                                                                                                  | **Proposed:** same as account, unless the user published to IPFS/Filecoin                                                                                                               |
| Content on Pinata / Lighthouse                               | Privacy policy: may persist indefinitely on those networks                                     | Matches disaster-recovery limits                                                                                                                                            | Keep the public caveat; unpin when a deletion request is fulfilled, knowing third-party nodes may still hold copies                                                                     |
| Credits / billing records                                    | Minimum 7 years                                                                                | No payment provider is connected (`docs/security.md`); credit ledger still exists                                                                                           | **Proposed:** keep 7 years if counsel agrees; mark **unverified** until finance confirms                                                                                                |
| Moderation and audit logs                                    | Privacy policy: retained indefinitely                                                          | Audit collections exist                                                                                                                                                     | **Proposed:** keep 24 months online, then archive privately; **indefinite** only if counsel requires it. Current public text says indefinite — owner must align policy and privacy page |
| IP addresses and access logs                                 | Privacy policy: up to 90 days                                                                  | No 90-day deletion job found                                                                                                                                                | **Unverified.** **Proposed:** 90 days, then delete or anonymize                                                                                                                         |
| Sign-in OTPs and issuance windows                            | Not numbered on the privacy page                                                               | OTP TTL 5 minutes in `login.ts`; `scripts/configure-firestore-ttl.sh` can enable TTL on `authOTPs`, `authOTPIssuances`, `authPasswordAttempts`, `jobIdempotency`, `vlmJobs` | TTL script is dry-run unless `--apply`. Whether production TTL is on is **unverified**                                                                                                  |
| Session tokens                                               | 24h TTL in security docs                                                                       | In repo                                                                                                                                                                     | Keep                                                                                                                                                                                    |
| Firestore backups                                            | Disaster-recovery recommends 30 days daily / 90 days weekly for mainnet                        | Lifecycle JSON is an example only                                                                                                                                           | **Proposed:** 30 days daily, 90 days weekly, after confirming a bucket lifecycle exists                                                                                                 |
| CI artifacts                                                 | Workflows set 14 or 30 days                                                                    | In repo                                                                                                                                                                     | Keep workflow values                                                                                                                                                                    |
| Post-mortems in git                                          | Runbook path `docs/postmortems/`                                                               | Public repo                                                                                                                                                                 | **Proposed:** no personal data in git                                                                                                                                                   |

## 4. Deletion requests (proposed)

1. Verify the requester controls the account.
2. Delete or de-identify Firestore profile and private content.
3. Unpin LOAR-controlled IPFS objects where the API allows.
4. Delete Firebase Storage objects for that account.
5. Record the request privately (not in this public repo).
6. Tell the user which copies cannot be recalled (public chain history from the earlier product, third-party IPFS nodes, vendor logs still inside the vendor’s window).

Until an account-deletion path is built and tested, treat request handling as a **manual owner process**. Do not claim automated deletion.

## 5. Legal hold

If counsel or a regulator requires preservation, suspend deletion for the named records and note the hold privately.

## 6. Backups

Backups follow the same retention as section 3 once lifecycle rules exist. A restore drill must not write production. See [backup-restore-drill.md](./backup-restore-drill.md).

## 7. Approval

| Role  | Name | Date | Decision |
| ----- | ---- | ---- | -------- |
| Owner |      |      | Pending  |
