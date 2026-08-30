import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';

export const idempotencyMiddleware = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const key = req.headers['idempotency-key'] as string;
  
  if (!key) {
    res.status(400).json({ error: 'Idempotency-Key header is required' });
    return;
  }

  // Extract Tenant ID from headers or body
  const tenantId = (req.headers['x-tenant-id'] as string) || req.body.tenantId || req.body.tenant_id;

  if (!tenantId) {
    res.status(400).json({ error: 'Tenant ID is required (via X-Tenant-ID header or tenant_id in body)' });
    return;
  }

  try {
    // Check if the key already exists
    const existing = await prisma.idempotentRequest.findUnique({
      where: { idempotencyKey: key }
    });

    if (existing) {
      if (existing.tenantId !== tenantId) {
        res.status(400).json({ error: 'Idempotency key belongs to a different tenant' });
        return;
      }

      if (existing.status === 'PENDING') {
        res.status(409).json({ error: 'A request with this idempotency key is already in progress' });
        return;
      }

      if (existing.status === 'COMPLETED') {
        res.setHeader('Idempotency-Replay', 'true');
        res.setHeader('Content-Type', 'application/json');
        res.status(existing.responseStatus || 200).send(existing.responseBody);
        return;
      }

      // If FAILED, we fall through and allow reprocessing
    }

    // Try to lock/register the key
    try {
      if (existing) {
        // Update failed request back to pending
        await prisma.idempotentRequest.update({
          where: { idempotencyKey: key },
          data: { status: 'PENDING', responseStatus: null, responseBody: null }
        });
      } else {
        // Create new pending entry
        await prisma.idempotentRequest.create({
          data: {
            idempotencyKey: key,
            tenantId: tenantId,
            status: 'PENDING'
          }
        });
      }
    } catch (createError: any) {
      // Handle potential race condition if another process created it concurrently
      if (createError.code === 'P2002') {
        const concurrent = await prisma.idempotentRequest.findUnique({
          where: { idempotencyKey: key }
        });
        if (concurrent && concurrent.status === 'COMPLETED') {
          res.setHeader('Idempotency-Replay', 'true');
          res.setHeader('Content-Type', 'application/json');
          res.status(concurrent.responseStatus || 200).send(concurrent.responseBody);
          return;
        }
        res.status(409).json({ error: 'A request with this idempotency key is already in progress' });
        return;
      }
      throw createError;
    }

    // Intercept res.send/res.json to record response once execution is complete
    const originalSend = res.send;
    res.send = function (body?: any): Response {
      // Restore original send to avoid recursion
      res.send = originalSend;

      let responseBody = '';
      if (typeof body === 'string') {
        responseBody = body;
      } else if (body !== undefined) {
        responseBody = JSON.stringify(body);
      }

      // Record success or failure in the background
      const status = res.statusCode >= 500 ? 'FAILED' : 'COMPLETED';
      
      prisma.idempotentRequest.update({
        where: { idempotencyKey: key },
        data: {
          status,
          responseStatus: res.statusCode,
          responseBody
        }
      }).catch((err) => {
        console.error('Failed to update idempotency key status:', err);
      });

      return originalSend.call(this, body);
    };

    next();
  } catch (error) {
    console.error('Idempotency middleware error:', error);
    res.status(500).json({ error: 'Internal server error during idempotency processing' });
  }
};
