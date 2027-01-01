# Owner actions left after this preparatory PR

> **DRAFT — pending owner approval.**  
> Nothing below was applied to live systems by this pull request.

1. Read and approve or edit the four draft policies in this folder.
2. Import [`.github/rulesets/protect-main.json`](../../.github/rulesets/protect-main.json) only if you accept the owner bypass tradeoff in [branch-protection.md](./branch-protection.md).
3. Complete [mfa-checklist.md](./mfa-checklist.md) on live accounts. Do not lock yourself out.
4. Confirm whether production backup cron, backup bucket, and Firestore TTL are actually running. The repo contains the scripts; it does not prove they run.
5. After the local synthetic drill, run the isolated production-backup restore in [backup-restore-drill.md](./backup-restore-drill.md) with **isolated-project** credentials.
6. Align [data-retention.md](./data-retention.md) with the public privacy policy, especially audit-log retention and the 90-day IP log claim.
7. Confirm vendor console membership and DPAs privately. Do not put account emails in this public repo.
8. Name a backup on-call. The incident runbook still says rotation is TBD.
9. Do not treat this pack as SOC 2 compliance or as the start of an examination.
