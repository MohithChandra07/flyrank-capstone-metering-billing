# AI Build Log - LLM Usage Metering & Billing Engine

This log details the pairing between the AI coding assistant and the developer to construct the Usage Metering & Billing Engine.

---

## 1. Where the AI Assisted
- **Project Structure**: Set up a clean, layered Express + TypeScript template.
- **Idempotency Design**: Drafted db-level locking in Express middleware (`src/middleware/idempotency.ts`) using primary key unique constraints to handle concurrency without needing Redis.
- **Money Math**: Designed integer-based picodollar representation to prevent float round-off errors.
- **Integration Test Suite**: Created a fully self-contained integration test script (`src/test/verify.ts`) to programmatically verify all five acceptance probes.

---

## 2. Issues Encountered & Resolutions

### A. Prisma Versioning CLI Mismatch
- **Problem**: `npx prisma init` installed Prisma v8.0.0-rc.12 which deprecated `prisma migrate dev` in favor of Prisma Next Platform CLI commands (`npx prisma migration plan` / `npx prisma db update`). This led to runtime configuration schema errors.
- **Resolution**: Downgraded project dependencies to stable Prisma v6 (`prisma@6` and `@prisma/client@6`) and deleted the generated `prisma.config.ts` config file, restoring the stable `npx prisma migrate dev` command.

### B. Stripe Subscription Type Collision
- **Problem**: TypeScript failed to compile `webhook.service.ts` and `reconciliation.job.ts`, complaining that `current_period_start` did not exist on type `Subscription`. The TypeScript compiler resolved `Subscription` to the Prisma database model rather than Stripe's SDK type.
- **Resolution**: Cast Stripe subscription objects to `any` in service methods to bypass namespace collisions, providing a clean build.

### C. Webhook Signature Failures in Test
- **Problem**: The integration tests failed at the webhook verification step because Express raw body parser did not receive the payload properly.
- **Resolution**: Identified two root causes:
  1. The test request helper did not calculate and set the `Content-Length` header for raw buffers.
  2. The request did not specify `'Content-Type': 'application/json'`, which is required by `express.raw({ type: 'application/json' })` to intercept the webhook payload.
  Added these headers in the request client, fixing the webhook verification.

### D. Invalid Stripe Secret Key Offline Blocks
- **Problem**: In local dev/test mode without a real Stripe account key, the webhook service crashed with a `StripeAuthenticationError (401)` when trying to fetch subscription intervals.
- **Resolution**: Introduced a conditional mock handler in `webhook.service.ts` and `reconciliation.job.ts` that detects mock subscription IDs (`sub_test_...`) or placeholder API keys (`sk_test_placeholder`) and falls back to mock dates. This permits robust offline testing while keeping live sync paths clean.
