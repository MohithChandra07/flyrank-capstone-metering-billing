import { prisma } from '../config/database';
import { stripe } from '../services/stripe.service';
import { QuotaService } from '../services/quota.service';

const quotaService = new QuotaService();

export class ReconciliationJob {
  /**
   * Run the subscription reconciliation task against Stripe
   */
  async reconcileSubscriptions(): Promise<void> {
    console.log('[Reconciliation] Starting subscription reconciliation against Stripe...');
    
    try {
      // Find all subscriptions containing Stripe references
      const subscriptions = await prisma.subscription.findMany({
        where: {
          stripeSubscriptionId: { not: null }
        },
        include: {
          tenant: true
        }
      });

      console.log(`[Reconciliation] Found ${subscriptions.length} Stripe subscriptions to reconcile.`);

      for (const localSub of subscriptions) {
        if (!localSub.stripeSubscriptionId) continue;

        if (localSub.stripeSubscriptionId.startsWith('sub_test') || process.env.STRIPE_SECRET_KEY === 'sk_test_placeholder') {
          console.log(`[Reconciliation] Mocking subscription verification for tenant: ${localSub.tenant.name}`);
          continue;
        }

        try {
          // Retrieve subscription from Stripe
          const stripeSub = (await stripe.subscriptions.retrieve(localSub.stripeSubscriptionId)) as any;

          const stripeStart = new Date(stripeSub.current_period_start * 1000);
          const stripeEnd = new Date(stripeSub.current_period_end * 1000);
          const stripeStatus = stripeSub.status;

          // Check if there is any mismatch in dates or status
          const hasStatusMismatch = localSub.status !== stripeStatus;
          const hasStartMismatch = localSub.currentPeriodStart.getTime() !== stripeStart.getTime();
          const hasEndMismatch = localSub.currentPeriodEnd.getTime() !== stripeEnd.getTime();

          if (hasStatusMismatch || hasStartMismatch || hasEndMismatch) {
            console.warn(
              `[RECONCILIATION WARNING] Discrepancy detected for tenant ${localSub.tenant.name} (${localSub.tenantId}):`,
              `Local status: ${localSub.status} vs Stripe: ${stripeStatus}.`,
              `Local period: ${localSub.currentPeriodStart.toISOString()} - ${localSub.currentPeriodEnd.toISOString()} vs Stripe period: ${stripeStart.toISOString()} - ${stripeEnd.toISOString()}`
            );

            // Sync/correct the local database state to match Stripe (the source of truth)
            await prisma.subscription.update({
              where: { id: localSub.id },
              data: {
                status: stripeStatus,
                currentPeriodStart: stripeStart,
                currentPeriodEnd: stripeEnd
              }
            });

            console.log(`[Reconciliation] Synchronized database subscription for tenant ${localSub.tenantId} to match Stripe.`);
          }
        } catch (subError: any) {
          console.error(`[Reconciliation] Failed to process subscription ${localSub.stripeSubscriptionId} for tenant ${localSub.tenantId}:`, subError.message);
          // If subscription doesn't exist on Stripe, we should trigger a failure alert
          if (subError.statusCode === 404) {
            console.error(`[RECONCILIATION ALERT] Subscription ${localSub.stripeSubscriptionId} was not found on Stripe! Reverting tenant to Free plan.`);
            const freePlan = await prisma.plan.findUnique({ where: { name: 'Free' } });
            if (freePlan) {
              const now = new Date();
              const start = new Date(now.getFullYear(), now.getMonth(), 1);
              const end = new Date(start);
              end.setMonth(end.getMonth() + 1);

              await prisma.subscription.update({
                where: { id: localSub.id },
                data: {
                  planId: freePlan.id,
                  stripeSubscriptionId: null,
                  status: 'active',
                  currentPeriodStart: start,
                  currentPeriodEnd: end
                }
              });
            }
          }
        }
      }

      console.log('[Reconciliation] Subscription reconciliation complete.');
    } catch (error: any) {
      console.error('[Reconciliation Error] Critical error during reconciliation:', error.message);
    }
  }

  /**
   * Scans all active subscriptions and checks if they are near or at quota limit
   */
  async checkQuotaAlerts(): Promise<void> {
    console.log('[Quota Alerts] Scanning tenants for quota limits...');

    try {
      const subscriptions = await prisma.subscription.findMany({
        where: {
          status: 'active'
        },
        include: {
          tenant: true,
          plan: true
        }
      });

      for (const sub of subscriptions) {
        const rollup = await quotaService.getUsageRollup(
          sub.tenantId,
          sub.currentPeriodStart,
          sub.currentPeriodEnd
        );

        // Check API call limit percentage
        const apiUsagePct = rollup.apiCallsUsed / sub.plan.apiCallLimit;
        if (apiUsagePct >= 1.0) {
          console.error(`[QUOTA ALERT] Tenant ${sub.tenant.name} (${sub.tenantId}) has reached 100% of their monthly API call limit (${rollup.apiCallsUsed}/${sub.plan.apiCallLimit})!`);
        } else if (apiUsagePct >= 0.8) {
          console.warn(`[QUOTA ALERT] Tenant ${sub.tenant.name} (${sub.tenantId}) is at ${Math.round(apiUsagePct * 100)}% of their monthly API call limit (${rollup.apiCallsUsed}/${sub.plan.apiCallLimit}).`);
        }

        // Check Token limit percentage
        const tokenUsagePct = rollup.tokensUsed / sub.plan.tokenLimit;
        if (tokenUsagePct >= 1.0) {
          console.error(`[QUOTA ALERT] Tenant ${sub.tenant.name} (${sub.tenantId}) has reached 100% of their monthly AI token limit (${rollup.tokensUsed}/${sub.plan.tokenLimit})!`);
        } else if (tokenUsagePct >= 0.8) {
          console.warn(`[QUOTA ALERT] Tenant ${sub.tenant.name} (${sub.tenantId}) is at ${Math.round(tokenUsagePct * 100)}% of their monthly AI token limit (${rollup.tokensUsed}/${sub.plan.tokenLimit}).`);
        }
      }

      console.log('[Quota Alerts] Quota alert scan complete.');
    } catch (error: any) {
      console.error('[Quota Alerts Error] Failed scanning alerts:', error.message);
    }
  }

  /**
   * Deletes processed idempotency keys older than 24 hours
   */
  async cleanExpiredIdempotencyKeys(): Promise<void> {
    console.log('[Key Cleanup] Starting database cleanup of old idempotency keys...');
    
    try {
      const cutOff = new Date(Date.now() - 24 * 60 * 60 * 1000); // 24 hours ago
      
      const result = await prisma.idempotentRequest.deleteMany({
        where: {
          createdAt: {
            lt: cutOff
          }
        }
      });

      console.log(`[Key Cleanup] Successfully deleted ${result.count} expired idempotency keys.`);
    } catch (error: any) {
      console.error('[Key Cleanup Error] Failed to clean expired keys:', error.message);
    }
  }
}
