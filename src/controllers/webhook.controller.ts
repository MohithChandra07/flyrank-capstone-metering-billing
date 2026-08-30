import { Request, Response } from 'express';
import { stripe } from '../services/stripe.service';
import { WebhookService } from '../services/webhook.service';

const webhookService = new WebhookService();

export const stripeWebhookController = async (req: Request, res: Response): Promise<void> => {
  const sig = req.headers['stripe-signature'] as string;
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!sig || !webhookSecret) {
    res.status(400).json({ error: 'Missing Stripe signature header or webhook secret config' });
    return;
  }

  let event;

  try {
    // Construct event verifies signature and parses raw request body (req.body must be a Buffer)
    event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
  } catch (err: any) {
    console.error(`Webhook Signature Verification Failed: ${err.message}`);
    res.status(400).send(`Webhook Error: ${err.message}`);
    return;
  }

  try {
    // Process the verified event asynchronously or synchronously
    await webhookService.processEvent(event);
    res.status(200).json({ received: true });
  } catch (error: any) {
    console.error('Error processing webhook event:', error);
    res.status(500).json({ error: 'Internal server error processing webhook' });
  }
};
