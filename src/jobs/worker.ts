import dotenv from 'dotenv';
// Load environment variables
dotenv.config();

import { ReconciliationJob } from './reconciliation.job';

const reconciliationJob = new ReconciliationJob();

async function runWorker() {
  console.log('----------------------------------------------------');
  console.log('Background Worker Started');
  console.log(`Time: ${new Date().toISOString()}`);
  console.log('----------------------------------------------------');

  // Run all tasks immediately on boot for easy developer verification
  try {
    console.log('[Worker] Executing initial database key cleanup...');
    await reconciliationJob.cleanExpiredIdempotencyKeys();

    console.log('[Worker] Executing initial Stripe subscription reconciliation...');
    await reconciliationJob.reconcileSubscriptions();

    console.log('[Worker] Executing initial Quota alerts scan...');
    await reconciliationJob.checkQuotaAlerts();
  } catch (error) {
    console.error('[Worker Error] Initial boot execution failed:', error);
  }

  // 1. Schedule hourly cleanup of expired idempotency keys (older than 24h)
  const HOURLY_INTERVAL = 1 * 60 * 60 * 1000;
  setInterval(async () => {
    console.log(`[Scheduled Worker] Running hourly key cleanup at ${new Date().toISOString()}`);
    await reconciliationJob.cleanExpiredIdempotencyKeys();
  }, HOURLY_INTERVAL);

  // 2. Schedule daily sync / reconciliation and quota alert scans
  const DAILY_INTERVAL = 24 * 60 * 60 * 1000;
  setInterval(async () => {
    console.log(`[Scheduled Worker] Running daily reconciliation and quota alert scan at ${new Date().toISOString()}`);
    await reconciliationJob.reconcileSubscriptions();
    await reconciliationJob.checkQuotaAlerts();
  }, DAILY_INTERVAL);

  console.log('Background worker scheduler is active and running.');
}

runWorker().catch((error) => {
  console.error('Critical background worker crash:', error);
  process.exit(1);
});
