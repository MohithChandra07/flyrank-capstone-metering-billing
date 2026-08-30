import { Request, Response } from 'express';
import { BillingService } from '../services/billing.service';

const billingService = new BillingService();

export const getUsageController = async (req: Request, res: Response): Promise<void> => {
  const tenantId = 
    (req.headers['x-tenant-id'] as string) || 
    (req.query.tenantId as string) || 
    (req.query.tenant_id as string);

  if (!tenantId) {
    res.status(400).json({ error: 'Tenant ID is required (via X-Tenant-ID header or tenant_id query param)' });
    return;
  }

  try {
    const summary = await billingService.getUsageSummary(tenantId);
    res.status(200).json(summary);
  } catch (error: any) {
    console.error('Error in getUsageController:', error);
    res.status(500).json({ error: 'An unexpected error occurred compiling usage.' });
  }
};
