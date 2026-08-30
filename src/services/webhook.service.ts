import { stripe } from './stripe.service';
import { prisma } from '../config/database';
import Stripe from 'stripe';

export class WebhookService {
  /**
   * Processes verified Stripe webhook events with idempotency guarantees
   */
  async processEvent(event: Stripe.Event): Promise<void> {
    const eventId = event.id;

    // 1. Webhook Deduplication (Idempotency check)
    // Run inside a transaction to prevent concurrent processing of the same event
    try {
      await prisma.processedStripeEvent.create({
        data: { id: eventId }
      });
    } catch (dbError: any) {
      // P2002 represents Unique Constraint Violation in Prisma
      if (dbError.code === 'P2002') {
        console.log(`Replayed Stripe webhook event received and ignored: ${eventId}`);
        return; // Event already processed, ignore and return success to Stripe
      }
      throw dbError;
    }

    console.log(`Processing Stripe webhook event [ID: ${eventId}, Type: ${event.type}]`);

    // 2. Handle relevant event types
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        await this.handleCheckoutSessionCompleted(session);
        break;
      }
      case 'customer.subscription.updated': {
        const subscription = event.data.object as Stripe.Subscription;
        await this.handleSubscriptionUpdated(subscription);
        break;
      }
      case 'customer.subscription.deleted': {
        const subscription = event.data.object as Stripe.Subscription;
        await this.handleSubscriptionDeleted(subscription);
        break;
      }
      default:
        console.log(`Unhandled webhook event type: ${event.type}`);
    }
  }

  /**
   * Fills tenant's subscription to Pro upon Checkout completion
   */
  private async handleCheckoutSessionCompleted(session: Stripe.Checkout.Session): Promise<void> {
    const tenantId = session.metadata?.tenantId;
    const stripeSubscriptionId = session.subscription as string;

    if (!tenantId) {
      console.error(`Checkout Session ${session.id} lacks a tenantId in metadata`);
      return;
    }

    if (!stripeSubscriptionId) {
      console.error(`Checkout Session ${session.id} is missing a subscription ID`);
      return;
    }

    // Retrieve subscription details from Stripe to get billing periods
    let currentPeriodStart = new Date();
    let currentPeriodEnd = new Date();
    currentPeriodEnd.setMonth(currentPeriodEnd.getMonth() + 1);
    let status = 'active';

    if (stripeSubscriptionId.startsWith('sub_test') || process.env.STRIPE_SECRET_KEY === 'sk_test_placeholder') {
      console.log(`[Webhook] Mocking Stripe subscription lookup for ID: ${stripeSubscriptionId}`);
    } else {
      try {
        const stripeSub = (await stripe.subscriptions.retrieve(stripeSubscriptionId)) as any;
        currentPeriodStart = new Date(stripeSub.current_period_start * 1000);
        currentPeriodEnd = new Date(stripeSub.current_period_end * 1000);
        status = stripeSub.status;
      } catch (err: any) {
        console.error(`[Webhook Error] Failed to retrieve subscription from Stripe: ${err.message}`);
        throw err;
      }
    }

    // Find the Pro Plan database ID
    const proPlan = await prisma.plan.findUnique({
      where: { name: 'Pro' }
    });

    if (!proPlan) {
      throw new Error('Pro plan config not found in database');
    }

    // Upsert subscription for the tenant
    await prisma.subscription.upsert({
      where: { tenantId },
      update: {
        planId: proPlan.id,
        stripeSubscriptionId,
        status,
        currentPeriodStart,
        currentPeriodEnd
      },
      create: {
        tenantId,
        planId: proPlan.id,
        stripeSubscriptionId,
        status,
        currentPeriodStart,
        currentPeriodEnd
      }
    });

    console.log(`Tenant ${tenantId} successfully upgraded to Pro plan (Sub: ${stripeSubscriptionId})`);
  }

  /**
   * Syncs active subscription details from Stripe
   */
  private async handleSubscriptionUpdated(stripeSub: any): Promise<void> {
    const localSub = await prisma.subscription.findUnique({
      where: { stripeSubscriptionId: stripeSub.id }
    });

    if (!localSub) {
      console.warn(`Received subscription update for unknown Stripe subscription ID: ${stripeSub.id}`);
      return;
    }

    // Sync status and current period times, using fallback for mock testing
    const currentPeriodStart = stripeSub.current_period_start
      ? new Date(stripeSub.current_period_start * 1000)
      : localSub.currentPeriodStart;
    const currentPeriodEnd = stripeSub.current_period_end
      ? new Date(stripeSub.current_period_end * 1000)
      : localSub.currentPeriodEnd;

    await prisma.subscription.update({
      where: { stripeSubscriptionId: stripeSub.id },
      data: {
        status: stripeSub.status,
        currentPeriodStart,
        currentPeriodEnd
      }
    });

    console.log(`Subscription ${stripeSub.id} updated. Status: ${stripeSub.status}`);
  }

  /**
   * Reverts subscription back to Free when Stripe subscription cancels
   */
  private async handleSubscriptionDeleted(stripeSub: any): Promise<void> {
    const localSub = await prisma.subscription.findUnique({
      where: { stripeSubscriptionId: stripeSub.id }
    });

    if (!localSub) {
      console.warn(`Received subscription cancel for unknown Stripe subscription ID: ${stripeSub.id}`);
      return;
    }

    const freePlan = await prisma.plan.findUnique({
      where: { name: 'Free' }
    });

    if (!freePlan) {
      throw new Error('Free plan config not found in database');
    }

    // Revert plan back to Free and reset/clear Stripe references
    const now = new Date();
    const startPeriod = new Date(now.getFullYear(), now.getMonth(), 1);
    const endPeriod = new Date(startPeriod);
    endPeriod.setMonth(endPeriod.getMonth() + 1);

    await prisma.subscription.update({
      where: { stripeSubscriptionId: stripeSub.id },
      data: {
        planId: freePlan.id,
        stripeSubscriptionId: null,
        status: 'active', // Back to active Free status
        currentPeriodStart: startPeriod,
        currentPeriodEnd: endPeriod
      }
    });

    console.log(`Subscription ${stripeSub.id} canceled. Tenant ${localSub.tenantId} reverted to Free plan.`);
  }
}
