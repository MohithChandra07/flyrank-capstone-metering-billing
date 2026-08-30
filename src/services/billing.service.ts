import { QuotaService } from './quota.service';

const quotaService = new QuotaService();

export class BillingService {
  /**
   * Generates a monthly billing summary for a tenant
   */
  async getUsageSummary(tenantId: string) {
    // 1. Retrieve the tenant's current subscription & active plan
    const { subscription, plan } = await quotaService.getTenantSubscription(tenantId);

    // 2. Compute aggregate usage during the active period
    const rollup = await quotaService.getUsageRollup(
      tenantId,
      subscription.currentPeriodStart,
      subscription.currentPeriodEnd
    );

    // 3. Convert picodollars to standard USD float for display formatting
    // 1 picodollar = 1e-12 USD
    const costInDollars = Number(rollup.costInPicodollars) / 1_000_000_000_000;

    return {
      tenantId,
      planName: plan.name,
      subscriptionStatus: subscription.status,
      billingPeriod: {
        start: subscription.currentPeriodStart,
        end: subscription.currentPeriodEnd
      },
      apiCalls: {
        used: rollup.apiCallsUsed,
        limit: plan.apiCallLimit
      },
      tokens: {
        used: rollup.tokensUsed,
        limit: plan.tokenLimit
      },
      cost: {
        picodollars: rollup.costInPicodollars.toString(),
        dollars: costInDollars,
        formatted: `$${costInDollars.toFixed(6)}`
      }
    };
  }
}
