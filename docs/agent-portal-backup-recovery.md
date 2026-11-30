# Agent portal backup and recovery

The production backup captures the complete MongoDB database because agent transactions reference CRM, residential, vendor, document, notification, and audit collections. A partial agent-only dump cannot guarantee referential recovery.

## Daily backup

1. Install MongoDB Database Tools on the backup runner.
2. Set `MONGODB_URI` and `AGENT_BACKUP_DIR` to a restricted, encrypted volume.
3. Run `npm run backup:agent-portal` at least daily.
4. Copy both the archive and its `.manifest.json` file to immutable off-site storage.
5. Run `npm run verify:agent-recovery -- <manifest-path>` and alert on failure.

The manifest records the archive size and SHA-256 checksum. Verification rejects empty, changed, unsupported, future-dated, or stale backups. Set `AGENT_BACKUP_MAX_AGE_HOURS` to match the recovery-point objective; the default verification window is 30 hours.

## Recovery drill

1. Provision an isolated MongoDB recovery database. Never test against production.
2. Set its URI in `MONGODB_URI` and run `npm run restore:agent-portal -- <manifest-path>` without `--apply` for preflight.
3. Set `CONFIRM_AGENT_PORTAL_RESTORE=RESTORE`, then run `npm run restore:agent-portal -- <manifest-path> --apply`.
4. Start the application against the isolated database and verify `/api/health/ready`, agent sign-in, portfolio counts, one transaction workspace, documents, and cross-portal event delivery.
5. Record the achieved recovery time, backup age, manifest checksum, tester, and result. Repeat quarterly and after schema changes.

Restore uses `--drop` and is intentionally guarded by both `--apply` and an exact confirmation variable. Production recovery still requires an approved incident change and a traffic cutover plan.
