# Agent Portal Production Runbook

## Release gate

1. Back up MongoDB and verify restore in the staging environment.
2. Run `npm run migrate:agent-portal` and review the dry-run plan.
3. Run `npm run migrate:agent-portal:apply` only after approval.
4. Run the focused agent tests, full backend regression suite, and `npm run test:agent:e2e` against staging.
5. Verify email provider delivery, GridFS uploads/downloads, PDF/ZIP generation, notification worker heartbeat, and calendar-provider health.
6. Enable `AGENT_PORTAL_ENABLED=true` first for the approved pilot environment.

## Required configuration

- `MONGODB_URI`
- `PUBLIC_APP_URL` using HTTPS
- `AGENT_PORTAL_ENABLED=true`
- Optional `AGENT_PORTAL_PILOT_EMAILS` comma-separated allowlist for controlled rollout
- Email provider credentials and verified sender
- `AGENT_NOTIFICATION_WORKER_ENABLED=true`
- Optional `INSPECTION_PARSER_PROVIDER=generic_json`, `INSPECTION_PARSER_URL`, and `INSPECTION_PARSER_TOKEN`; omit or use `manual` for human-only review
- Optional `CALENDAR_PROVIDER_BASE_URL`
- Optional provider tokens named `CALENDAR_PROVIDER_TOKEN_<CREDENTIAL_KEY>`

Secrets are environment-owned. Calendar connection records contain only a credential key, never the secret value.

## Monitoring

Poll the staff-only `GET /api/agent-admin/metrics` endpoint and alert on:

- agent API 5xx responses;
- notification sweep failures or missing sweep runs;
- sustained PDF/ZIP or GridFS errors;
- calendar connection status `error`;
- email-outbox permanent failures;
- elevated request rate-limit responses.

Retain structured application logs with the `X-Request-ID` response value. Do not log invitation tokens, document contents, message bodies, payment fields, or private contact data.

## Rollback

1. Set `AGENT_PORTAL_ENABLED=false`.
2. Stop the notification worker if it is contributing to the incident.
3. Preserve records and audit history; do not drop indexes or delete transactions.
4. Roll back the application release.
5. Restore the database only for confirmed destructive corruption and only through the approved restore procedure.

## Live acceptance journey

Use separate staff, agent, and homeowner staging accounts. Verify agent approval, invitation acceptance, explicit homeowner consent, request upload, availability request and confirmation, estimate visibility without approval authority, logged messaging, completion ZIP/PDF contents, notification preferences, reward approval, expiration, suspension, revocation, and protected endpoint denial after access ends.
