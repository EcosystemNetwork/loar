# Backup restore drill

> **DRAFT — pending owner approval.**  
> The local drill in this pack uses synthetic data only. It is **not** a restore of a production backup.

**Related:** [disaster-recovery.md](../disaster-recovery.md), [backup-cron.ts](../../apps/server/src/scripts/backup-cron.ts), [firestore-backup.ts](../../apps/server/src/scripts/firestore-backup.ts), [firestore-restore.ts](../../apps/server/src/scripts/firestore-restore.ts)

## What exists today (in repo)

- Firestore export: `apps/server/src/scripts/firestore-backup.ts`
- Scheduler loop: `apps/server/src/scripts/backup-cron.ts` (needs `FIRESTORE_BACKUP_BUCKET` and a service account)
- Import: `apps/server/src/scripts/firestore-restore.ts` (writes to **the project of the loaded service account**; `--confirm` is required)

Whether the cron is running in production, and whether a backup bucket exists, is **unverified**.

Firebase Storage, Pinata, Lighthouse, and Redis are outside the Firestore export. See the “What is NOT backed up” table in [disaster-recovery.md](../disaster-recovery.md).

Canon-memory vectors are Firestore documents (`canonEmbeddings`). There is no MongoDB database backup script in this repository.

## Local synthetic drill (safe to repeat)

This drill:

- Starts two Firestore emulators on loopback
- Writes synthetic documents (`example.test` emails only)
- Snapshots the source
- Restores into a **different** emulator project (`demo-loar-drill-target`)
- Refuses production hosts, non-`demo-` project IDs, and production credential env vars
- Does not call `firestore-restore.ts` against any live project

```bash
# From the repo root. Unset production credentials first.
unset FIREBASE_SERVICE_ACCOUNT FIREBASE_SERVICE_ACCOUNT_PATH GOOGLE_APPLICATION_CREDENTIALS FIRESTORE_BACKUP_BUCKET

node scripts/soc2/restore-drill.mjs --self-test-guards
node scripts/soc2/restore-drill.mjs --local-synthetic --isolated-target
```

Evidence lands in [evidence/restore-drill-local-synthetic.json](./evidence/restore-drill-local-synthetic.json). Copy [evidence/restore-drill-log-template.md](./evidence/restore-drill-log-template.md) for later runs.

Needs Java (Firestore emulator) and network once to fetch `firebase-tools` if it is not already installed. No paid service is required.

## What the owner must run to test a real production backup

Do this only after the local drill passes. Use a **new isolated Firebase project**, never production. This pack does not create that project (no paid services, no production access).

1. Confirm a recent export exists in the production backup bucket (path prefix from `FIRESTORE_BACKUP_PREFIX`, default `backups/`). Do not download the export into this public git repo.
2. Create an isolated Firebase project used only for restore tests. Enable Firestore.
3. Create a service account **on the isolated project** with import rights there, and read-only rights on the backup bucket. Do **not** use the production server service account.
4. On a trusted machine, dry-run (no `--confirm`):

   ```bash
   # Credentials must be the ISOLATED project's service account, not production.
   export FIREBASE_SERVICE_ACCOUNT_PATH="$HOME/.config/loar/restore-drill-isolated-sa.json"

   npx tsx apps/server/src/scripts/firestore-restore.ts \
     --backup gs://YOUR_BACKUP_BUCKET/backups/TIMESTAMP
   ```

5. Confirm the dry-run printed the isolated project id, not production. If it printed the production project id, **stop**.
6. Restore into the isolated project only:

   ```bash
   npx tsx apps/server/src/scripts/firestore-restore.ts \
     --backup gs://YOUR_BACKUP_BUCKET/backups/TIMESTAMP \
     --confirm
   ```

7. Spot-check a few collections in the isolated Firebase console. Do not point `api.loar.fun` at the isolated project.
8. Confirm production `https://api.loar.fun/health` is still healthy.
9. Delete or wipe the isolated project when finished.
10. Fill the evidence template. Store it privately if it names real backup paths.

`firestore-restore.ts` has no isolated-target flag. The only production safety is: load credentials for the isolated project, and never pass production credentials during a drill.

## Approval

| Role  | Name | Date | Decision |
| ----- | ---- | ---- | -------- |
| Owner |      |      | Pending  |
