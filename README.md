# LLM Usage Metering & Billing Engine

A robust, production-grade backend service built using **Node.js (TypeScript), Express, Prisma ORM, and PostgreSQL**. 

This engine is designed to answer three critical questions for SaaS applications:
1. **How much has a customer used?**
2. **How much should they pay?** (calculated using integer-based picodollar pricing rules)
3. **Have they reached their plan limits?** (enforced honestly at boundaries with 429/402 responses)

---

## 1. System Architecture

Below is the execution flow and architectural mapping:

```
                     +---------------------------------------+
                     |                Client                 |
                     +---+-------------------------------+---+
                         | POST /generate                | GET /usage
                         | (with Idempotency-Key)        |
                         v                               v
            +------------+------------+         +--------+--------+
            |  Idempotency Middleware |         | Billing Service |
            +------------+------------+         +--------+--------+
                         | Lock / Check Key              | Get Rollups
                         v                               v
            +------------+------------+         +--------+--------+
            |      Quota Service      |         |  Prisma Client  |
            +------------+------------+         +--------+--------+
                         | Allow / Check Limit           |
                         v                               |
            +------------+------------+                  |
            |      Meter Service      |                  |
            +------------+------------+                  |
                         | Record event                  |
                         v                               |
            +------------+-------------------------------+----+
            |                  PostgreSQL Database            |
            +------------+-------------------------------+----+
                         ^                               ^
                         | Sync Hook                     | Sync Check
            +------------+------------+         +--------+--------+
            |  Stripe Webhook Handler |         |   Reconciler    |
            +------------+------------+         +--------+--------+
                         ^                               ^
                         | Signed Event                  | GET Subscription
                         | (Checkout/Updates)            |
                     +---+-------------------------------+---+
                     |                Stripe                 |
                     +---------------------------------------+
```

### Architectural Highlights
- **Layered Architecture**: Decouples Express HTTP routing/controllers, core service logic (idempotency, quotas, billing rollups), and the Prisma persistence layer.
- **Boundary Honesty**: Evaluates current billing period usage events *before* recording a new request. If the user is over their limit, it responds with `429 Too Many Requests`. If their subscription status is suspended/unpaid (e.g. `past_due`, `unpaid`), it returns `402 Payment Required`.
- **Exactly-Once Metering**: Implements database-level transaction locking on an `IdempotentRequest` table using the request's unique `Idempotency-Key` header. Prevents double-counting by returning identical cached payloads for replayed keys and blocking concurrent requests.
- **Webhook Deduplication**: Webhooks from Stripe are signature-verified and logged in a `ProcessedStripeEvent` table within a transaction to guarantee they are processed exactly once.

---

## 2. Pinned Pricing Constants & Money Math

To prevent floating-point representation errors, all currency calculations are stored as integer **picodollars** ($10^{-12}$ USD).
- **API Call Fee**: $1,000,000$ picodollars ($0.000001 USD / call)
- **AI Input Tokens**: $75,000$ picodollars / token ($0.075 USD / million tokens)
- **AI Cached Input Tokens**: $18,750$ picodollars / token ($0.01875 USD / million tokens)
- **AI Output Tokens**: $300,000$ picodollars / token ($0.30 USD / million tokens)
- **AI Reasoning Tokens**: $300,000$ picodollars / token (reasoning counts as output, same price as output)

---

## 3. Setup and Run Instructions

### Prerequisites
- Node.js (v18+)
- Docker and Docker Compose

### 1. Launch Database
Launch PostgreSQL on port `5434` (selected to avoid port conflicts with standard Postgres setups):
```bash
docker compose up -d
```

### 2. Configure Environment Variables
Create a `.env` file in the project root (see `.env.example`):
```env
PORT=3000
DATABASE_URL="postgresql://postgres:postgres_password@localhost:5434/billing_engine?schema=public"
STRIPE_SECRET_KEY="sk_test_your_secret_key"
STRIPE_WEBHOOK_SECRET="whsec_your_webhook_signing_secret"
```

### 3. Apply Migrations & Seed Database
Install dependencies, run the migrations, and seed initial plans (Free & Pro) and the demo tenant:
```bash
npm install
npm run migrate
npm run seed
```

### 4. Boot the Server & Background Worker
Start the API server in development mode:
```bash
npm run dev
```

To boot the background worker (which handles daily Stripe reconciliation, daily quota scans, and cleanup of old idempotency keys):
```bash
npm run worker
```

---

## 4. Verification & Testing

Execute the comprehensive integration test suite verifying all 5 acceptance probes:
```bash
npm run test:integration
```

---

## 5. Limitations & Design Notes

- **Offline/Test Mocking**: The Stripe webhook sync contains a mocking layer: if the subscription ID starts with `sub_test` or no real Stripe keys are supplied, the server mocks the retrieval call to Stripe. This enables offline validation and evaluation without needing real Stripe accounts.
- **In-Memory Scheduling**: The background worker runs via standard JavaScript `setInterval` loops rather than Redis-backed queues (e.g. BullMQ) to satisfy the $0 credit card constraint and keep dependencies minimal.
