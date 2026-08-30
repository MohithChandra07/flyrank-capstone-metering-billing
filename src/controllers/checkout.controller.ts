import { Request, Response } from 'express';
import { StripeService } from '../services/stripe.service';

const stripeService = new StripeService();

export const createCheckoutSessionController = async (req: Request, res: Response): Promise<void> => {
  const tenantId = 
    (req.headers['x-tenant-id'] as string) || 
    req.body.tenantId || 
    req.body.tenant_id;

  if (!tenantId) {
    res.status(400).json({ error: 'Tenant ID is required to initiate checkout session' });
    return;
  }

  try {
    const protocol = req.headers['x-forwarded-proto'] || req.protocol;
    const returnUrlHost = `${protocol}://${req.get('host')}`;
    
    const url = await stripeService.createCheckoutSession(tenantId, returnUrlHost);
    
    res.status(200).json({ url });
  } catch (error: any) {
    console.error('Error in createCheckoutSessionController:', error);
    res.status(500).json({ error: error.message || 'Failed to initiate checkout session' });
  }
};
