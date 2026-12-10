const { Router } = require('express')
const { prisma } = require('../db')

const router = Router()

router.get('/', async (req, res) => {
  const plans = await prisma.membershipPlan.findMany({
    where: { isActive: true },
    orderBy: { priceMinor: 'asc' },
    select: { id: true, code: true, name: true, priceMinor: true, currency: true, billingPeriod: true, entitlements: true },
  })
  return res.json({ data: plans, paymentProviderConfigured: false })
})

module.exports = router
