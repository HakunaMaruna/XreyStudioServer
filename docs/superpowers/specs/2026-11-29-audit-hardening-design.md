# Audit Hardening — design (short)

## Intent
Fix the 11 Important findings from the read-only audit of `2bd3dec` in
`HakunaMaruna/XreyStudioServer`: cross-tenant MCP writes, RollyPay SSRF,
non-idempotent payments/cloud balance, relay idle timeout, backup scheduler
races, token-revocation fallback, non-atomic restore, and missing CI coverage
for agent/updater. Then verify and push.

## Goals
- Tenant writes are checked against ownership at plan creation **and** approval.
- Money transitions are atomic and idempotent under retries and concurrency.
- Long-lived relay connections survive idle periods.
- Scheduled backups run once per cluster; restore rolls back on failure.
- Access-token revocation is shared or fails closed.
- Agent/updater are built or tested in CI.

## Non-goals
- Minor audit findings (naming/collisions/role mismatch in settings UI).
- Refactors beyond the files that own the findings.
- New dependencies or breaking API changes.

## Constraints
- Work on branch `fix/audit-hardening`; push only after checks pass.
- NestJS 10 / Prisma 5 / Jest 29 / plain Node agent; keep existing style.
- Every behavior change gets a failing test first (TDD).
- Verification must include backend typecheck, lint, unit tests, build and
  frontend lint/build.

## Approach
Patch in place: use `isOwnerActor()` plus datastore ownership predicates in
MCP plan paths; harden the URL validator; use conditional Prisma updates,
unique constraints and atomic arithmetic for money; clear the relay socket
timeout after connect; add cluster lock to the backup scheduler; make token
revocation fail closed; add `psql --single-transaction`; extend CI matrices.

## Decisions made here
- Schema changes are additive constraints only, with no data migration.
- `MCP_APPROVAL_TOKEN` remains panel-wide; ownership—not token secrecy—is the
  tenant boundary.
- Push target is `main` unless the user says otherwise.
