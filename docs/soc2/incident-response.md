# Incident Response and Breach Notification Policy

> **DRAFT — pending owner approval.**  
> Not a statement of SOC 2 compliance. Notification clocks below are **proposed** until counsel or the owner adopts them.

**Policy owner:** LOAR owner  
**Operational runbook:** [docs/incident-response.md](../incident-response.md)  
**Data-loss runbook:** [docs/disaster-recovery.md](../disaster-recovery.md)  
**Secret leak steps:** [docs/secrets-rotation.md](../secrets-rotation.md)

This policy does not replace those runbooks. Use the runbook for the first minutes of an incident. Use this document for roles, evidence, and breach notification.

## 1. Purpose

Detect, contain, recover from, and record security and availability incidents, including personal-data breaches.

## 2. Scope

Production LOAR: `loar.fun`, `api.loar.fun`, `mcp.loar.fun`, Firestore, Firebase Storage, Redis, and the vendors in [vendor-management.md](./vendor-management.md).

## 3. Roles

| Role               | Who today                         | Notes                                                                                                                    |
| ------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Incident commander | Primary `ADMIN_ADDRESSES` account | [incident-response.md](../incident-response.md) states on-call rotation is TBD and the primary admin is de-facto on-call |
| Owner              | GitHub admin `EcosystemNetwork`   | Approves user notice and vendor escalations                                                                              |
| Backup             | **Unverified**                    | No second on-call is documented in the repo                                                                              |

## 4. Severity

Use the SEV1 / SEV2 / SEV3 table in [docs/incident-response.md](../incident-response.md). Treat confirmed or reasonably suspected exposure of personal data, credentials, or non-public user content as **SEV1**.

## 5. Response flow

1. Open an incident record (time, symptom, surface). The runbook uses a Slack `#ops` thread; whether that channel exists in production is **unverified**.
2. Contain using the kill-switch playbook in the runbook when users are losing money or data.
3. Preserve evidence: timestamps, request IDs, audit rows (`platformConfigAudit`, content audit log), and vendor tickets. Do not paste secrets or personal data into the public repository.
4. Eradicate and recover. Secret leaks follow [secrets-rotation.md](../secrets-rotation.md). Data loss follows [disaster-recovery.md](../disaster-recovery.md). Restore drills must target an isolated project; see [backup-restore-drill.md](./backup-restore-drill.md).
5. Write a post-mortem within 72 hours for SEV1 and SEV2, using the template in the runbook. Store post-mortems privately if they contain personal data; the runbook’s `docs/postmortems/` path is for non-sensitive write-ups only.

CSAM scanning stays on. An incident is not a reason to disable PhotoDNA, Hive, or the local hash path.

## 6. Breach notification (proposed)

A **personal-data breach** is unauthorized access, disclosure, alteration, or loss of personal data LOAR holds (account email or phone, recovery email, prompts tied to an account, private universe content, and similar).

### 6.1 Internal clock (proposed)

| Step                                       | When                                                                                            | Who                |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------ |
| Declare SEV1 and start the incident record | Immediately on suspicion                                                                        | Incident commander |
| Owner notified                             | Within 1 hour of declaration                                                                    | Incident commander |
| Scope: what data, whose data, which vendor | Within 24 hours, updated as facts change                                                        | Owner              |
| Counsel / regulator assessment             | Within 24 hours of confirming a breach                                                          | Owner              |
| User notice when required                  | Without undue delay after confirmation; **proposed target 72 hours** unless law requires sooner | Owner              |

These clocks are **proposed**. They are not a claim that LOAR currently meets a statutory deadline.

### 6.2 Who to notify (proposed)

Notify, as applicable law requires:

1. Affected users, at the email or recovery email on the account, with: what happened, what data, what LOAR is doing, what the user should do, and a contact address.
2. The competent regulator or supervisory authority when the law requires it.
3. Vendors whose systems were involved, using the security contact on that vendor’s trust page.
4. Law enforcement when CSAM or another mandatory report applies. Follow the existing scanning and moderation path; do not copy illegal material into tickets or git.

Public status notes must not include personal data, secrets, or exploit details.

### 6.3 What the current runbook does not yet cover

[docs/incident-response.md](../incident-response.md) covers operational SEV response, kill switches, and post-mortems. It does **not** currently define user or regulator breach notice. Until this draft is approved, the owner still decides notice case by case.

## 7. Evidence to keep (private)

- Incident record and timeline
- Who was notified, when, and by what channel
- Backup / restore drill logs if recovery used a backup
- Post-mortem and follow-up tasks

Do not commit personal data, secrets, or non-public hostnames to this public repository.

## 8. Approval

| Role  | Name | Date | Decision |
| ----- | ---- | ---- | -------- |
| Owner |      |      | Pending  |
