# Backup restore drill — local synthetic evidence

> **DRAFT — pending owner approval.**  
> This log is a **local synthetic** drill. It is not a restore of a production backup.

| Field                    | Value                                                                     |
| ------------------------ | ------------------------------------------------------------------------- |
| Drill ID                 | local-synthetic-2026-12-30                                                |
| Kind                     | `local-synthetic`                                                         |
| Production data touched? | No                                                                        |
| Production written?      | No                                                                        |
| Source                   | Firestore emulator `demo-loar-drill-source` on `127.0.0.1:18080`          |
| Isolated target          | Firestore emulator `demo-loar-drill-target` on `127.0.0.1:18081`          |
| Command                  | `node scripts/soc2/restore-drill.mjs --local-synthetic --isolated-target` |

## Safety checks

| Check                                          | Result                                           |
| ---------------------------------------------- | ------------------------------------------------ |
| Target host is loopback                        | Pass                                             |
| Target project id starts with `demo-`          | Pass                                             |
| Production service-account JSON was not loaded | Pass                                             |
| Guard refused production-shaped targets        | Pass (`api.loar.fun`, `loar-db`, `--production`) |

## Results

| Step                                                | Result                                         |
| --------------------------------------------------- | ---------------------------------------------- |
| Guard self-test                                     | Pass                                           |
| Source emulator started with repo `firestore.rules` | Pass                                           |
| Synthetic documents written                         | Pass (5 documents, `example.test` emails only) |
| Snapshot taken to a local temp directory            | Pass                                           |
| Isolated target emulator started                    | Pass                                           |
| Snapshot restored into the isolated target          | Pass (5 documents, hash matched)               |
| Source still intact after restore                   | Pass                                           |
| Emulators stopped                                   | Pass                                           |

Machine-readable log: [restore-drill-local-synthetic.json](./restore-drill-local-synthetic.json)

## Outcome

- Pass / fail: **Pass**
- Notes: Local emulators only. No GCS bucket, no production Firestore, no paid service.
- Follow-up: Owner runs the isolated production-backup restore in [../backup-restore-drill.md](../backup-restore-drill.md).
