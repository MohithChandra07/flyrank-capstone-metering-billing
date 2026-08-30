import Stripe from 'stripe';
import { prisma } from '../config/database';

// Initialize Stripe SDK if the API key is present
const stripeSecret = process.env.STRIPE_SECRET_KEY || 'sk_test_placeholder';
export const stripe = new Stripe(stripeSecret, {
  apiVersion: '2025-02-11.acacia' as any // Pin stable API version
});

export class StripeService {
  /**
   * Retrieves or creates a Stripe Customer ID for a Tenant
   */
  async getOrCreateCustomer(tenantId: string): Promise<string> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId }
    });

    if (!tenant) {
      throw new Error(`Tenant with ID ${tenantId} not found`);
    }

    if (tenant.stripeCustomerId) {
      return tenant.stripeCustomerId;
    }

    // Create a new Customer in Stripe
    const customer = await stripe.customers.create({
      email: tenant.email,
      name: tenant.name,
      metadata: {
        tenantId: tenant.id
      }
    });

    // Save Customer ID back to database
    await prisma.tenant.update({
      where: { id: tenant.id },
      data: { stripeCustomerId: customer.id }
    });

    return customer.id;
  }

  /**
   * Generates a Stripe Checkout Session URL for subscription upgrade
   */
  async createCheckoutSession(tenantId: string, returnUrlHost: string): Promise<string> {
    const stripeCustomerId = await this.getOrCreateCustomer(tenantId);

    const session = await stripe.checkout.sessions.create({
      customer: stripeCustomerId,
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: 'Pro Plan Monthly Subscription',
              description: '10,000 API calls & 1,000,000 AI tokens/month limit'
            },
            unit_amount: 2900, // $29.00 USD
            recurring: {
              interval: 'month'
            }
          },
          quantity: 1
        }
      ],
      mode: 'subscription',
      success_url: `${returnUrlHost}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${returnUrlHost}/checkout/cancel`,
      metadata: {
        tenantId
      }
    });

    if (!session.url) {
      throw new Error('Stripe failed to generate Checkout Session URL');
    }

    return session.url;
  }
}
