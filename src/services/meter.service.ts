import { prisma } from '../config/database';
import { PRICING } from '../config/pricing';
import { UsageEvent } from '@prisma/client';

export class MeterService {
  /**
   * Record a billable AI token generation request
   */
  async recordUsage(params: {
    tenantId: string;
    idempotencyKey: string;
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
  }): Promise<UsageEvent> {
    const {
      tenantId,
      idempotencyKey,
      inputTokens = 0,
      cachedInputTokens = 0,
      outputTokens = 0,
      reasoningTokens = 0
    } = params;

    // Validate inputs
    if (inputTokens < 0 || cachedInputTokens < 0 || outputTokens < 0 || reasoningTokens < 0) {
      throw new Error('Token counts cannot be negative');
    }

    const quantity = inputTokens + cachedInputTokens + outputTokens + reasoningTokens;

    // Calculate microcents / picodollars
    const inputCost = BigInt(inputTokens) * PRICING.TOKEN.INPUT;
    const cachedCost = BigInt(cachedInputTokens) * PRICING.TOKEN.CACHED_INPUT;
    const outputCost = BigInt(outputTokens) * PRICING.TOKEN.OUTPUT;
    
    // Reasoning tokens count as output tokens
    const reasoningCost = BigInt(reasoningTokens) * PRICING.TOKEN.REASONING;
    const apiCallCost = PRICING.API_CALL;

    const costInPicodollars = inputCost + cachedCost + outputCost + reasoningCost + apiCallCost;

    // Store in database
    return await prisma.usageEvent.create({
      data: {
        tenantId,
        type: 'AI_TOKENS',
        quantity,
        inputTokens,
        cachedInputTokens,
        outputTokens,
        reasoningTokens,
        costInPicodollars,
        timestamp: new Date(),
        idempotencyKey
      }
    });
  }
}
