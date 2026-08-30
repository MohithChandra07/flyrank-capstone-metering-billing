import { Request, Response, NextFunction } from 'express';

export const errorHandler = (
  err: any,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  console.error('Captured unhandled error:', err);

  if (res.headersSent) {
    return;
  }

  // Handle JSON body parser parsing errors (e.g. malformed JSON)
  if (err instanceof SyntaxError && 'status' in err && err.status === 400) {
    res.status(400).json({ error: 'Malformed JSON payload' });
    return;
  }

  // Default server error
  res.status(500).json({
    error: 'Internal Server Error',
    message: err.message || 'An unexpected error occurred'
  });
};
