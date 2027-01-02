# SOC 2 Type 1 preparatory pack

> **DRAFT — pending owner approval.**  
> This pack is preparatory work only. It does **not** claim that LOAR is SOC 2 compliant, that a Type 1 examination has started, or that any control below is operating unless a linked repository artifact shows it.

LOAR is a small, mostly solo-run product. This folder collects draft policies and checklists an owner can review before any auditor conversation.

## What this pack is

| Document                                             | Purpose                                                                           |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| [access-control.md](./access-control.md)             | Who may reach code, admin tools, and production systems                           |
| [incident-response.md](./incident-response.md)       | Policy overlay on the existing operational runbook, including breach notification |
| [vendor-management.md](./vendor-management.md)       | How vendors are inventoried and reviewed, plus the inventory                      |
| [data-retention.md](./data-retention.md)             | Retention rules, with proposed periods marked                                     |
| [mfa-checklist.md](./mfa-checklist.md)               | MFA for admin and infrastructure accounts                                         |
| [branch-protection.md](./branch-protection.md)       | Reviewable GitHub ruleset for `main` (not applied)                                |
| [backup-restore-drill.md](./backup-restore-drill.md) | Non-destructive restore drill and production steps for the owner                  |
| [owner-actions.md](./owner-actions.md)               | Manual steps left for the owner                                                   |

Operational runbooks that already exist, and that these drafts point to rather than replace:

- [Incident response runbook](../incident-response.md)
- [Disaster recovery](../disaster-recovery.md)
- [Secrets rotation](../secrets-rotation.md)
- [Security overview](../security.md)

`SECURITY.md` and `docs/bug-bounty.md` are unchanged.

## Evidence labels used in this pack

| Label          | Meaning                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------ |
| **In repo**    | A file, workflow, or config in this repository shows the item                              |
| **Unverified** | The public site or another doc claims it, but this repository does not show it is enforced |
| **Proposed**   | A control or retention period suggested for owner approval; not in force                   |
| **Gap**        | Needed for a later SOC 2 conversation; not present today                                   |

## Out of scope for this pack

- Applying GitHub rulesets or any other live setting
- Changing production data, backups, or billing
- Building a new sign-in or MFA system
- Weakening CSAM scanning
