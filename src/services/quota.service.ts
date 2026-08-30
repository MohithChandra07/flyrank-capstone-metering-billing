import { prisma } from '../config/database';
import { Subscription, Plan } from '@prisma/client';

export interface UsageRollup {
  apiCallsUsed: number;
  tokensUsed: number;
  costInPicodollars: bigint;
}

export class QuotaService {
  /**
   * Fetch active subscription for a tenant, falling back to a default Free plan if not found.
   */
  async getTenantSubscription(tenantId: string): Promise<{ subscription: Subscription; plan: Plan }> {
    const sub = await prisma.subscription.findUnique({
      where: { tenantId },
      include: { plan: true }
    });

    if (sub) {
      return { subscription: sub, plan: sub.plan };
    }

    // Fallback: If no subscription exists, query or default to a Free plan
    let freePlan = await prisma.plan.findUnique({ where: { name: 'Free' } });
    if (!freePlan) {
      // Create it if it somehow doesn't exist
      freePlan = await prisma.plan.create({
        data: { name: 'Free', apiCallLimit: 1000, tokenLimit: 100000 }
      });
    }

    const now = new Date();
    const currentPeriodStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const currentPeriodEnd = new Date(currentPeriodStart);
    currentPeriodEnd.setMonth(currentPeriodEnd.getMonth() + 1);

    // Create a temporary/unsaved subscription object to return
    const fallbackSub: Subscription = {
      id: 'fallback-sub-id',
      tenantId,
      planId: freePlan.id,
      stripeSubscriptionId: null,
      status: 'active',
      currentPeriodStart,
      currentPeriodEnd,
      createdAt: now,
      updatedAt: now
    };

    return { subscription: fallbackSub, plan: freePlan };
  }

  /**
   * Summarize usage events in the tenant's current billing period
   */
  async getUsageRollup(tenantId: string, start: Date, end: Date): Promise<UsageRollup> {
    const aggregations = await prisma.usageEvent.aggregate({
      where: {
        tenantId,
        timestamp: {
          gte: start,
          lte: end
        }
      },
      _count: {
        id: true
      },
      _sum: {
        quantity: true,
        costInPicodollars: true
      }
    });

    return {
      apiCallsUsed: aggregations._count.id || 0,
      tokensUsed: aggregations._sum.quantity || 0,
      costInPicodollars: aggregations._sum.costInPicodollars || 0n
    };
  }

  /**
   * Perform boundary checking for a requested usage action
   */
  async checkQuota(
    tenantId: string,
    requestedTokens: number
  ): Promise<{ allowed: boolean; statusCode?: number; reason?: string; limit?: number; current?: number }> {
    const { subscription, plan } = await this.getTenantSubscription(tenantId);

    // 1. Subscription status validation (Payment Status Checks)
    const activeStatuses = ['active', 'trialing'];
    if (!activeStatuses.includes(subscription.status)) {
      return {
        allowed: false,
        statusCode: 402,
        reason: `Payment Required: Your subscription is currently '${subscription.status}'. Please upgrade or settle outstanding invoices.`
      };
    }

    // 2. Compute current usage
    const rollup = await this.getUsageRollup(
      tenantId,
      subscription.currentPeriodStart,
      subscription.currentPeriodEnd
    );

    // 3. API calls limit validation
    if (rollup.apiCallsUsed >= plan.apiCallLimit) {
      return {
        allowed: false,
        statusCode: 429,
        reason: `Quota Exceeded: Monthly API call limit of ${plan.apiCallLimit.toLocaleString()} reached. Current: ${rollup.apiCallsUsed}.`,
        limit: plan.apiCallLimit,
        current: rollup.apiCallsUsed
      };
    }

    // 4. Token limit validation
    const projectedTokens = rollup.tokensUsed + requestedTokens;
    if (projectedTokens > plan.tokenLimit) {
      return {
        allowed: false,
        statusCode: 429,
        reason: `Quota Exceeded: Monthly AI token limit of ${plan.tokenLimit.toLocaleString()} would be exceeded. Requested: ${requestedTokens.toLocaleString()}, Current usage: ${rollup.tokensUsed.toLocaleString()}.`,
        limit: plan.tokenLimit,
        current: rollup.tokensUsed
      };
    }

    return { allowed: true };
  }
}
