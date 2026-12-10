const { PrismaClient } = require('@prisma/client')

const prisma = new PrismaClient()

async function seed() {
  await prisma.role.upsert({
    where: { code: 'USER' },
    create: { code: 'USER', name: 'User' },
    update: { name: 'User' },
  })
  await prisma.role.upsert({
    where: { code: 'ADMIN' },
    create: { code: 'ADMIN', name: 'Administrator' },
    update: { name: 'Administrator' },
  })

  await prisma.role.upsert({
    where: { code: 'SUPERADMIN' },
    create: { code: 'SUPERADMIN', name: 'Super Administrator' },
    update: { name: 'Super Administrator' },
  })

  await prisma.membershipPlan.upsert({
    where: { code: 'FREE' },
    create: {
      code: 'FREE',
      name: 'Free',
      priceMinor: 0,
      currency: 'UZS',
      entitlements: {
        tier: 'FREE',
        freeBooks: true,
        freeAudiobooks: true,
        bookmarks: true,
        basicVocabulary: true,
        basicProgress: true,
        premiumBooks: false,
        premiumAudiobooks: false,
        advancedStatistics: false,
      },
    },
    update: {},
  })
  await prisma.membershipPlan.upsert({
    where: { code: 'PREMIUM' },
    create: {
      code: 'PREMIUM',
      name: 'Premium',
      priceMinor: null,
      currency: 'UZS',
      billingPeriod: 'MONTHLY',
      entitlements: {
        tier: 'PREMIUM',
        freeBooks: true,
        freeAudiobooks: true,
        bookmarks: true,
        basicVocabulary: true,
        basicProgress: true,
        premiumBooks: true,
        premiumAudiobooks: true,
        advancedStatistics: true,
      },
    },
    update: {},
  })
}

seed()
  .catch((error) => {
    console.error('Reference data seeding failed')
    console.error(error.code || error.name || 'UNKNOWN_ERROR')
    process.exitCode = 1
  })
  .finally(async () => prisma.$disconnect())
