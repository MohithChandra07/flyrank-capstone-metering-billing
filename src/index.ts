import dotenv from 'dotenv';
// Load environment variables early
dotenv.config();

import express from 'express';
import { idempotencyMiddleware } from './middleware/idempotency';
import { generateController } from './controllers/generate.controller';
import { getUsageController } from './controllers/billing.controller';
import { createCheckoutSessionController } from './controllers/checkout.controller';
import { stripeWebhookController } from './controllers/webhook.controller';
import { errorHandler } from './middleware/errorHandler';

const app = express();
const port = process.env.PORT || 3000;

// 1. Stripe Webhook raw body parser
// Webhook signature verification requires the exact raw payload from Stripe.
app.post(
  '/webhooks/stripe',
  express.raw({ type: 'application/json' }),
  stripeWebhookController
);

// 2. Global middlewares for normal routes
app.use(express.json());

// 3. Billing & Metering Endpoints
app.post('/generate', idempotencyMiddleware, generateController);
app.get('/usage', getUsageController);

// 4. Stripe Checkout Session Redirect Endpoints
app.post('/checkout/session', createCheckoutSessionController);

// Dummy checkout redirect routes for Stripe Checkout callbacks
app.get('/checkout/success', (req, res) => {
  const sessionId = req.query.session_id;
  res.status(200).json({
    status: 'success',
    message: 'Checkout succeeded! Your subscription upgrade is being processed.',
    sessionId
  });
});

app.get('/checkout/cancel', (_req, res) => {
  res.status(200).json({
    status: 'cancelled',
    message: 'Checkout was cancelled by the user. Your subscription has not been changed.'
  });
});

// Health check endpoint
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'OK', timestamp: new Date() });
});

// 5. Global Error Handling Middleware (must be registered last)
app.use(errorHandler);

// Start the server
const server = app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});

export { app, server };
