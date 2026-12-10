const { prisma } = require('../db')

async function hasPremiumAccess(userId) {
  const active = await prisma.subscription.findFirst({
    where: {
      userId,
      status: 'ACTIVE',
      plan: { code: 'PREMIUM', isActive: true },
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    select: { id: true },
  })
  return Boolean(active)
}

async function canAccessBook(userId, book) {
  return !book.isPremium || hasPremiumAccess(userId)
}

module.exports = { hasPremiumAccess, canAccessBook }
