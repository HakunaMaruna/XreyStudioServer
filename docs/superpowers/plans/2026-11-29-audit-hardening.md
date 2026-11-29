# Audit Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the 11 Important audit findings on `fix/audit-hardening`, verify, and push.

**Architecture:** Patch existing NestJS/Prisma services in place. Enforce tenant ownership with `isOwnerActor()` plus scoped Prisma predicates at both plan creation and approval. Make money transitions atomic with conditional updates and unique constraints. Fix relay/backup/token lifecycle issues and extend CI coverage.

**Tech Stack:** TypeScript, NestJS 10, Prisma 5, Jest 29, plain Node.js agent, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-29-audit-hardening-design.md`

## Global Constraints
- Branch: `fix/audit-hardening`. Push only after all checks pass.
- No breaking API changes; no new runtime dependencies.
- Every behavior change gets a failing test before implementation.
- Checks before push: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` in `backend/`; lint/build in `frontend/`.

## Review Focus
- Tenant actor with `Role.ADMIN` and `isOwner: false` must not read or write another organization's nodes/users.
- Retried or concurrent webhook must not provision a plan twice or duplicate a payment.
- Concurrent debits must not produce a negative or lost-update balance.
- Idle direct relay connection must stay open beyond 3 seconds.
- Two backend replicas must not both schedule/run a backup.

---

### Task 1: Scope MCP write plans to the actor's organization

**Files:**
- Modify: `backend/src/modules/mcp/mcp-plan.service.ts`
- Modify: `backend/src/modules/mcp/mcp.guard.ts` (only if the actor shape needs an owner field)
- Test: `backend/src/modules/mcp/mcp-plan.tenant.spec.ts`

- [ ] **Step 1: Write failing tests** for a tenant `Role.ADMIN` non-owner actor: `previewWrite('node_apply')` with another org's node must throw; `update_user` by another org's email must throw; `create_payment` for another org's user must throw; `approveUserStatusPlan` must reject non-owner tenant actors; approval must re-check node ownership after the plan was stored.
- [ ] **Step 2: Run the new spec and watch it fail** with the expected tenant errors.
- [ ] **Step 3: Implement** `isOwnerActor()` gates and `findFirst({ id/email, organizationId })` predicates in previews, `executeWrite`, and `approveWritePlan`; include `organizationId` in affected previews.
- [ ] **Step 4: Run the spec; then run the full backend unit suite** and fix regressions.
- [ ] **Step 5: Commit** `fix(mcp): scope write plans to actor organization`.

### Task 2: Harden RollyPay base URL validation

**Files:**
- Modify: `backend/src/modules/billing/billing-settings.service.ts`
- Test: `backend/src/modules/billing/billing-settings.service.spec.ts`

- [ ] **Step 1: Write failing tests** rejecting `172.17.0.1`, `2130706433`, `0x7f000001`, `[::ffff:127.0.0.1]`, userinfo, http, and allowing a public https URL.
- [ ] **Step 2: Run and watch it fail.**
- [ ] **Step 3: Implement** numeric/encoded IP rejection plus DNS resolution check for private/loopback/link-local/CGNAT/mapped ranges.
- [ ] **Step 4: Run spec and full backend suite.**
- [ ] **Step 5: Commit** `fix(billing): block SSRF in RollyPay base URL`.

### Task 3: Make payment and cloud balance updates atomic

**Files:**
- Modify: `backend/src/modules/payments/payments.service.ts`
- Modify: `backend/src/modules/cloud/cloud.service.ts`
- Modify: `backend/prisma/schema.prisma`
- Test: `backend/src/modules/payments/payments.idempotence.spec.ts`, `backend/src/modules/cloud/cloud.balance.spec.ts`

- [ ] **Step 1: Write failing tests**: a second `markPaid` call must not provision twice; two concurrent `debit()` calls must not both succeed from an insufficient balance; duplicate ledger reference must be rejected.
- [ ] **Step 2: Run and watch it fail.**
- [ ] **Step 3: Implement** conditional `updateMany({ where: { id, status: 'pending' } })` with provision only on `count === 1`; add `@@unique([externalId])` on `Payment` and ledger ref uniqueness; replace read-compute-write balance updates with conditional atomic SQL updates.
- [ ] **Step 4: Run specs, `prisma generate` if needed, full backend suite.**
- [ ] **Step 5: Commit** `fix(billing): make payments and cloud balance idempotent`.

### Task 4: Fix relay idle timeout, backup scheduler, restore, token revocation

**Files:**
- Modify: `agent/src/relay.js`
- Modify: `backend/src/modules/backups/backup-scheduler.service.ts`
- Modify: `backend/src/modules/backups/backups.service.ts`
- Modify: `backend/src/modules/auth/token-revocation.service.ts`
- Test: `agent/relay.test.js` (Node built-in test runner), backend specs where practical.

- [ ] **Step 1: Write failing tests** for relay idle survival and revocation fail-closed behavior.
- [ ] **Step 2: Run and watch them fail.**
- [ ] **Step 3: Implement** cleared socket timeout, cluster lock/scheduler guard, `psql --single-transaction`, and Redis-required revocation.
- [ ] **Step 4: Run focused tests and full backend suite.**
- [ ] **Step 5: Commit** `fix(reliability): relay timeout, backup locking, restore and revocation`.

### Task 5: Extend CI to agent and updater

**Files:**
- Modify: `.github/workflows/ci.yml`
- Modify: `.github/workflows/images.yml`
- Modify: `agent/package.json`, `updater/package.json` (test scripts only)

- [ ] **Step 1: Add relay test invocation and agent/updater build jobs** (config-only change; no unit test for YAML).
- [ ] **Step 2: Validate workflow YAML parses** with a local parser.
- [ ] **Step 3: Commit** `ci: cover agent and updater`.

### Task 6: Verify and push

- [ ] **Step 1: Run all checks** from Global Constraints and record output.
- [ ] **Step 2: Review the full diff** with `git diff --stat` and `git diff --check`.
- [ ] **Step 3: Push branch** `git push -u origin fix/audit-hardening`, then fast-forward `main` if the user's push target is `main`.
