# Agent Portal Data Retention and Privacy Policy

Agent access expiration removes protected access; it does not erase the homeowner's permanent property or service history.

## Default retention

- Transaction access history, consent, invitations, and operational messages: seven years after the final transaction update unless a different approved policy applies.
- Email delivery records and notification metadata: retain according to the central communications policy.
- Inspection, completion, invoice, and transaction-package source files: retain with the canonical property/order record and its applicable legal or contractual period.
- Metrics must not contain document contents, message bodies, invitation tokens, payment data, or raw customer contact data.

Configure the review horizon with `AGENT_RECORD_RETENTION_YEARS`. The staff-only `GET /api/agent-admin/retention-report` endpoint reports candidates. It never deletes records automatically.

## Required deletion procedure

1. Confirm identity, scope, legal hold, active dispute, warranty, tax, and contractual requirements.
2. Preserve immutable consent and access-revocation evidence when legally required.
3. Delete or anonymize through an approved, separately reviewed maintenance script.
4. Record the actor, authority, record counts, timestamp, and irreversible storage operations.
5. Re-run authorization and package-leakage tests after any retention implementation change.

Invitation tokens are stored only as hashes. Payment credentials, vendor private pricing, internal margin data, and homeowner passwords must never enter agent exports, logs, metrics, or transaction packages.
