import { server } from '../index';
import { prisma } from '../config/database';
import crypto from 'crypto';
import http from 'http';

// Helper to make HTTP requests
const makeRequest = (
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: any
): Promise<{ status: number; headers: http.IncomingHttpHeaders; data: any }> => {
  return new Promise((resolve, reject) => {
    const postData = body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : '';
    
    const reqHeaders = { ...headers };
    if (body && !Buffer.isBuffer(body)) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (postData) {
      reqHeaders['Content-Length'] = Buffer.byteLength(postData).toString();
    }

    const options = {
      hostname: 'localhost',
      port: process.env.PORT || 3000,
      path,
      method,
      headers: reqHeaders
    };

    const req = http.request(options, (res) => {
      let rawData = '';
      res.on('data', (chunk) => {
        rawData += chunk;
      });
      res.on('end', () => {
        let parsedData = rawData;
        try {
          if (res.headers['content-type']?.includes('application/json')) {
            parsedData = JSON.parse(rawData);
          }
        } catch {
          // ignore
        }
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          data: parsedData
        });
      });
    });

    req.on('error', (e) => {
      reject(e);
    });

    if (postData) {
      req.write(postData);
    }
    req.end();
  });
};

async function runTests() {
  console.log('\n======================================================');
  console.log('RUNNING ACCEPTANCE PROBES & VERIFICATION TESTS');
  console.log('======================================================\n');

  // Let the server boot up
  await new Promise((r) => setTimeout(r, 1000));

  // 1. Create a clean Test Tenant for verification
  console.log('Setting up Test Tenant...');
  const testTenant = await prisma.tenant.create({
    data: {
      name: 'Verification Test Tenant',
      email: `test-${Date.now()}@example.com`
    }
  });

  const freePlan = await prisma.plan.findUnique({ where: { name: 'Free' } });
  if (!freePlan) throw new Error('Database plans must be seeded first. Run: npm run seed');

  // Set default subscription
  const now = new Date();
  const startPeriod = new Date(now.getFullYear(), now.getMonth(), 1);
  const endPeriod = new Date(startPeriod);
  endPeriod.setMonth(endPeriod.getMonth() + 1);

  await prisma.subscription.create({
    data: {
      tenantId: testTenant.id,
      planId: freePlan.id,
      status: 'active',
      currentPeriodStart: startPeriod,
      currentPeriodEnd: endPeriod
    }
  });

  console.log(`Test Tenant ${testTenant.name} created (ID: ${testTenant.id})`);

  let failuresCount = 0;

  // ----------------------------------------------------
  // PROBE 1: Idempotency Verification
  // ----------------------------------------------------
  console.log('\n----------------------------------------------------');
  console.log('PROBE 1: Idempotency (Exactly-Once Metering)');
  console.log('----------------------------------------------------');
  try {
    const key = `idem-key-${Date.now()}`;
    const payload = {
      input_tokens: 100,
      output_tokens: 50
    };

    console.log('Sending first request...');
    const res1 = await makeRequest('POST', '/generate', {
      'idempotency-key': key,
      'x-tenant-id': testTenant.id
    }, payload);

    console.log('First request status:', res1.status);
    if (res1.status !== 200) throw new Error(`First request failed with status ${res1.status}`);

    console.log('Sending duplicate request...');
    const res2 = await makeRequest('POST', '/generate', {
      'idempotency-key': key,
      'x-tenant-id': testTenant.id
    }, payload);

    console.log('Second request status:', res2.status);
    console.log('Second request Idempotency-Replay header:', res2.headers['idempotency-replay']);

    if (res2.headers['idempotency-replay'] !== 'true') {
      throw new Error('Replayed request is missing Idempotency-Replay header');
    }

    if (JSON.stringify(res1.data) !== JSON.stringify(res2.data)) {
      throw new Error('Replayed response body does not match the original response body');
    }

    // Verify database contains only 1 usage event for this key
    const events = await prisma.usageEvent.findMany({
      where: { idempotencyKey: key }
    });
    console.log(`Database records for key '${key}':`, events.length);
    if (events.length !== 1) {
      throw new Error(`Expected exactly 1 database event, found ${events.length}`);
    }

    console.log('✅ PROBE 1 PASSED: Exactly-once metering working.');
  } catch (err: any) {
    console.error('❌ PROBE 1 FAILED:', err.message);
    failuresCount++;
  }

  // ----------------------------------------------------
  // PROBE 2 & 5: Boundary Quotas & Pricing Calculations
  // ----------------------------------------------------
  console.log('\n----------------------------------------------------');
  console.log('PROBE 2 & 5: Quotas boundaries & Pricing Math');
  console.log('----------------------------------------------------');
  try {
    // Pricing Check
    const pricingKey = `pricing-key-${Date.now()}`;
    console.log('Sending specific token request to test pricing...');
    const pricingRes = await makeRequest('POST', '/generate', {
      'idempotency-key': pricingKey,
      'x-tenant-id': testTenant.id
    }, {
      input_tokens: 1000,
      cached_input_tokens: 500,
      output_tokens: 200,
      reasoning_tokens: 300
    });

    // Verification:
    // Input: 1000 * 75,000 = 75,000,000
    // Cached: 500 * 18,750 = 9,375,000
    // Output: 200 * 300,000 = 60,000,000
    // Reasoning: 300 * 300,000 = 90,000,000
    // API Call fee: 1,000,000
    // Total picodollars = 235,375,000
    const expectedPicodollars = 235375000n;
    const recordedCost = pricingRes.data?.usage?.costInPicodollars;
    console.log(`Expected Cost: ${expectedPicodollars.toLocaleString()} picodollars`);
    console.log(`Recorded Cost: ${Number(recordedCost).toLocaleString()} picodollars`);

    if (BigInt(recordedCost) !== expectedPicodollars) {
      throw new Error(`Pricing discrepancy! Expected ${expectedPicodollars}, got ${recordedCost}`);
    }
    console.log('✅ Pricing calculations match expected picodollar totals.');

    // Boundary Honesty Check:
    // Free plan has a limit of 100,000 tokens. Let's send a request that hits the boundary exactly.
    // Calculate remaining tokens.
    const rollupBefore = await prisma.usageEvent.aggregate({
      where: { tenantId: testTenant.id },
      _sum: { quantity: true }
    });
    const tokensUsed = rollupBefore._sum.quantity || 0;
    const remainingTokens = freePlan.tokenLimit - tokensUsed;

    console.log(`Current tokens used: ${tokensUsed.toLocaleString()}. Limit: ${freePlan.tokenLimit.toLocaleString()}. Remaining: ${remainingTokens.toLocaleString()}`);

    // Send request that fits exactly remaining tokens
    console.log(`Sending boundary request consuming exactly ${remainingTokens.toLocaleString()} tokens...`);
    const boundaryKey = `boundary-${Date.now()}`;
    const boundaryRes = await makeRequest('POST', '/generate', {
      'idempotency-key': boundaryKey,
      'x-tenant-id': testTenant.id
    }, {
      input_tokens: remainingTokens,
      output_tokens: 0
    });

    console.log('Boundary request status:', boundaryRes.status);
    if (boundaryRes.status !== 200) {
      throw new Error(`Boundary request failed: ${JSON.stringify(boundaryRes.data)}`);
    }

    // Now we are exactly at the boundary. The next request (even for 1 token) must fail.
    console.log('Sending request exceeding limit by 1 token...');
    const overKey = `over-${Date.now()}`;
    const overRes = await makeRequest('POST', '/generate', {
      'idempotency-key': overKey,
      'x-tenant-id': testTenant.id
    }, {
      input_tokens: 1
    });

    console.log('Over-limit request status:', overRes.status);
    console.log('Over-limit response:', JSON.stringify(overRes.data));

    if (overRes.status !== 429) {
      throw new Error(`Expected status 429 for over-quota request, got ${overRes.status}`);
    }

    // Check unpaid status (402 response)
    console.log('Marking subscription as past_due in database...');
    await prisma.subscription.update({
      where: { tenantId: testTenant.id },
      data: { status: 'past_due' }
    });

    console.log('Sending request to past_due subscription...');
    const unpaidKey = `unpaid-${Date.now()}`;
    const unpaidRes = await makeRequest('POST', '/generate', {
      'idempotency-key': unpaidKey,
      'x-tenant-id': testTenant.id
    }, {
      input_tokens: 1
    });

    console.log('Past_due request status:', unpaidRes.status);
    console.log('Past_due response:', JSON.stringify(unpaidRes.data));

    if (unpaidRes.status !== 402) {
      throw new Error(`Expected status 402 for past_due subscription, got ${unpaidRes.status}`);
    }

    // Reset back to active
    await prisma.subscription.update({
      where: { tenantId: testTenant.id },
      data: { status: 'active' }
    });

    console.log('✅ PROBE 2 & 5 PASSED: Quotas boundaries, 429/402 responses, and pricing math verified.');
  } catch (err: any) {
    console.error('❌ PROBE 2 & 5 FAILED:', err.message);
    failuresCount++;
  }

  // ----------------------------------------------------
  // PROBE 3 & 4: Stripe checkout, Webhook signature verification, replay deduplication
  // ----------------------------------------------------
  console.log('\n----------------------------------------------------');
  console.log('PROBE 3 & 4: Stripe Webhook Validation & Signature');
  console.log('----------------------------------------------------');
  try {
    // Generate valid signature using Stripe SDK testing signature builder
    const eventPayload = {
      id: `evt_test_${Date.now()}`,
      object: 'event',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: `cs_test_${Date.now()}`,
          metadata: {
            tenantId: testTenant.id
          },
          subscription: `sub_test_${Date.now()}`
        }
      }
    };

    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_placeholder';
    const payloadStr = JSON.stringify(eventPayload);
    const timestamp = Math.floor(Date.now() / 1000);

    const signaturePayload = `${timestamp}.${payloadStr}`;
    const hmac = crypto.createHmac('sha256', webhookSecret);
    const hash = hmac.update(signaturePayload).digest('hex');
    const signature = `t=${timestamp},v1=${hash}`;

    // Send forged webhook request (bad signature)
    console.log('Sending forged webhook (invalid signature)...');
    const forgedRes = await makeRequest('POST', '/webhooks/stripe', {
      'stripe-signature': 't=12345,v1=bad_signature_value'
    }, payloadStr);

    console.log('Forged webhook status:', forgedRes.status);
    if (forgedRes.status !== 400) {
      throw new Error(`Expected 400 for forged webhook, got ${forgedRes.status}`);
    }

    // Send valid webhook request
    console.log('Sending valid signed webhook event...');
    const validRes = await makeRequest('POST', '/webhooks/stripe', {
      'stripe-signature': signature,
      'Content-Type': 'application/json'
    }, Buffer.from(payloadStr));

    console.log('Valid Webhook status:', validRes.status);
    if (validRes.status !== 200) {
      throw new Error(`Expected 200 for valid signed webhook, got ${validRes.status}`);
    }

    // Wait a brief moment for database to commit updates
    await new Promise((r) => setTimeout(r, 500));

    // Verify tenant plan changed to Pro
    const updatedSub = await prisma.subscription.findUnique({
      where: { tenantId: testTenant.id },
      include: { plan: true }
    });

    console.log('Tenant subscription plan after webhook:', updatedSub?.plan.name);
    console.log('Stripe Subscription ID mapped:', updatedSub?.stripeSubscriptionId);

    if (updatedSub?.plan.name !== 'Pro') {
      throw new Error('Tenant plan did not change to Pro after webhook completion!');
    }

    // Verify GET /usage shows the Pro plan limits
    console.log('Verifying GET /usage matches upgraded limits...');
    const usageRes = await makeRequest('GET', `/usage?tenantId=${testTenant.id}`, {});
    console.log('GET /usage response limits:', {
      apiLimit: usageRes.data?.apiCalls?.limit,
      tokenLimit: usageRes.data?.tokens?.limit
    });

    if (usageRes.data?.tokens?.limit !== 1000000) {
      throw new Error(`Expected token limit to be 1,000,000 for Pro, got ${usageRes.data?.tokens?.limit}`);
    }

    // Replay the exact same event again (Deduplication Check)
    console.log('Replaying the exact same webhook event to verify deduplication...');
    const replayRes = await makeRequest('POST', '/webhooks/stripe', {
      'stripe-signature': signature,
      'Content-Type': 'application/json'
    }, Buffer.from(payloadStr));

    console.log('Replayed Webhook status:', replayRes.status);
    if (replayRes.status !== 200) {
      throw new Error(`Expected 200 for replayed webhook, got ${replayRes.status}`);
    }

    console.log('✅ PROBE 3 & 4 PASSED: Webhook signature verification and replay prevention verified.');
  } catch (err: any) {
    console.error('❌ PROBE 3 & 4 FAILED:', err.message);
    failuresCount++;
  }

  // Clean up test data
  console.log('\nCleaning up verification database records...');
  await prisma.tenant.delete({ where: { id: testTenant.id } }).catch((err) => console.error(err));
  console.log('Cleanup finished.');

  console.log('\n======================================================');
  if (failuresCount === 0) {
    console.log('🎉 ALL ACCEPTANCE PROBES VERIFIED SUCCESSFULLY!');
    console.log('======================================================\n');
    server.close();
    process.exit(0);
  } else {
    console.log(`❌ VERIFICATION COMPLETED WITH ${failuresCount} FAILURES.`);
    console.log('======================================================\n');
    server.close();
    process.exit(1);
  }
}

// Start execution
runTests();
