import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding database...');

  // 1. Create or Update Plans
  const freePlan = await prisma.plan.upsert({
    where: { name: 'Free' },
    update: {
      apiCallLimit: 1000,
      tokenLimit: 100000, // 100k
    },
    create: {
      name: 'Free',
      apiCallLimit: 1000,
      tokenLimit: 100000,
    },
  });

  const proPlan = await prisma.plan.upsert({
    where: { name: 'Pro' },
    update: {
      apiCallLimit: 10000,
      tokenLimit: 1000000, // 1M
    },
    create: {
      name: 'Pro',
      apiCallLimit: 10000,
      tokenLimit: 1000000,
    },
  });

  console.log('Plans created/updated:', { freePlan, proPlan });

  // 2. Create or Update a Demo Tenant
  const demoTenant = await prisma.tenant.upsert({
    where: { email: 'demo@example.com' },
    update: {},
    create: {
      name: 'Demo Tenant',
      email: 'demo@example.com',
    },
  });

  console.log('Demo Tenant:', demoTenant);

  // 3. Create Subscription for Demo Tenant (default to Free)
  const now = new Date();
  const startPeriod = new Date(now.getFullYear(), now.getMonth(), 1); // Start of current month
  const endPeriod = new Date(startPeriod);
  endPeriod.setMonth(endPeriod.getMonth() + 1); // 1 month period

  const subscription = await prisma.subscription.upsert({
    where: { tenantId: demoTenant.id },
    update: {
      planId: freePlan.id,
      status: 'active',
      currentPeriodStart: startPeriod,
      currentPeriodEnd: endPeriod,
    },
    create: {
      tenantId: demoTenant.id,
      planId: freePlan.id,
      status: 'active',
      currentPeriodStart: startPeriod,
      currentPeriodEnd: endPeriod,
    },
  });

  console.log('Subscription seeded:', subscription);
  console.log('Seeding finished successfully!');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
