import { Request, Response } from 'express';
import { QuotaService } from '../services/quota.service';
import { MeterService } from '../services/meter.service';

const quotaService = new QuotaService();
const meterService = new MeterService();

export const generateController = async (req: Request, res: Response): Promise<void> => {
  const tenantId = (req.headers['x-tenant-id'] as string) || req.body.tenantId || req.body.tenant_id;
  const idempotencyKey = req.headers['idempotency-key'] as string;

  // Extract tokens from request body
  const inputTokens = Number(req.body.input_tokens ?? req.body.inputTokens ?? 0);
  const cachedInputTokens = Number(req.body.cached_input_tokens ?? req.body.cachedInputTokens ?? 0);
  const outputTokens = Number(req.body.output_tokens ?? req.body.outputTokens ?? 0);
  const reasoningTokens = Number(req.body.reasoning_tokens ?? req.body.reasoningTokens ?? 0);

  // Validate numeric types
  if (isNaN(inputTokens) || isNaN(cachedInputTokens) || isNaN(outputTokens) || isNaN(reasoningTokens)) {
    res.status(400).json({ error: 'Token parameters must be valid numbers' });
    return;
  }

  if (inputTokens < 0 || cachedInputTokens < 0 || outputTokens < 0 || reasoningTokens < 0) {
    res.status(400).json({ error: 'Token counts cannot be negative' });
    return;
  }

  const requestedTokens = inputTokens + cachedInputTokens + outputTokens + reasoningTokens;

  try {
    // 1. Quota Enforcement Boundary Check
    const quotaCheck = await quotaService.checkQuota(tenantId, requestedTokens);
    
    if (!quotaCheck.allowed) {
      res.status(quotaCheck.statusCode || 400).json({
        error: quotaCheck.reason,
        limit: quotaCheck.limit,
        current: quotaCheck.current
      });
      return;
    }

    // 2. Metering (Exactly-once storage)
    const event = await meterService.recordUsage({
      tenantId,
      idempotencyKey,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningTokens
    });

    // 3. Success Response (with BigInt serialization safety)
    res.status(200).json({
      success: true,
      message: 'AI response generated successfully',
      usage: {
        eventId: event.id,
        tenantId: event.tenantId,
        type: event.type,
        quantity: event.quantity,
        inputTokens: event.inputTokens,
        cachedInputTokens: event.cachedInputTokens,
        outputTokens: event.outputTokens,
        reasoningTokens: event.reasoningTokens,
        costInPicodollars: event.costInPicodollars.toString(),
        timestamp: event.timestamp
      }
    });
  } catch (error: any) {
    console.error('Error in generateController:', error);
    res.status(500).json({ error: 'An unexpected error occurred during processing' });
  }
};
