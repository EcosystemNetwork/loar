# Backup restore drill — evidence log template

> **DRAFT — pending owner approval.**  
> Copy this file for each drill. Keep production evidence private if it contains personal data. Local synthetic drills may be committed.

| Field                    | Value                                             |
| ------------------------ | ------------------------------------------------- |
| Drill ID                 |                                                   |
| Date (UTC)               |                                                   |
| Operator                 |                                                   |
| Kind                     | `local-synthetic` or `isolated-production-backup` |
| Production data touched? | Must be **no**                                    |
| Production written?      | Must be **no**                                    |

## Safety checks

| Check                                                         | Result |
| ------------------------------------------------------------- | ------ |
| Target host is loopback or an isolated non-production project |        |
| Target project id is not the production project               |        |
| Production service-account JSON was not loaded                |        |
| `FIRESTORE_BACKUP_BUCKET` was not used as a write target      |        |
| Guard refused a production-shaped target (negative test)      |        |

## Local synthetic drill

| Step                                       | Result |
| ------------------------------------------ | ------ |
| Source emulator started                    |        |
| Synthetic documents written                |        |
| Snapshot taken to a local directory        |        |
| Isolated target emulator started           |        |
| Snapshot restored into the isolated target |        |
| Document counts match                      |        |
| Content hashes match                       |        |
| Source still intact after restore          |        |
| Emulators stopped                          |        |

## Isolated restore of a real production backup (owner only)

Do not run this from CI. Do not point restore credentials at production.

| Step                                                            | Result |
| --------------------------------------------------------------- | ------ |
| Backup object path (no secrets)                                 |        |
| Isolated Firebase project id (not production)                   |        |
| Dry run of restore (`firestore-restore.ts` without `--confirm`) |        |
| Restore with `--confirm` into the isolated project              |        |
| Sample collections present                                      |        |
| Production `/health` still healthy                              |        |
| Isolated project deleted or wiped after the drill               |        |

## Outcome

- Pass / fail:
- Notes:
- Follow-up:
