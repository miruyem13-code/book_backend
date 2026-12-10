const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { validate } = require('../middleware/validate')
const { authenticate } = require('../middleware/auth')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')

const router = Router()
router.use(authenticate)

router.get('/me', async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.auth.id },
    select: {
      id: true, email: true, name: true, avatarUrl: true, preferredLanguage: true, emailVerifiedAt: true,
      role: { select: { code: true, name: true } }, createdAt: true,
    },
  })
  return res.json({ data: { ...user, emailVerified: Boolean(user.emailVerifiedAt), emailVerifiedAt: undefined } })
})

router.patch('/me', validate({
  body: z.object({
    name: z.string().trim().min(1).max(120).optional(),
    preferredLanguage: z.enum(['uz', 'en', 'ru']).optional(),
    avatarUrl: z.string().url().max(2048).nullable().optional(),
  }).refine((value) => Object.keys(value).length > 0, 'At least one field is required'),
}), async (req, res) => {
  const user = await prisma.user.update({
    where: { id: req.auth.id },
    data: req.validated.body,
    select: { id: true, email: true, name: true, avatarUrl: true, preferredLanguage: true, updatedAt: true },
  })
  return res.json({ data: user })
})

router.get('/me/subscription', async (req, res) => {
  const subscription = await prisma.subscription.findFirst({
    where: { userId: req.auth.id },
    orderBy: { createdAt: 'desc' },
    include: { plan: { select: { code: true, name: true, priceMinor: true, currency: true, billingPeriod: true, entitlements: true } } },
  })
  const current = subscription
    && subscription.status === 'ACTIVE'
    && (!subscription.expiresAt || subscription.expiresAt > new Date())
  return res.json({
    data: {
      subscription: subscription ? {
        id: subscription.id,
        status: subscription.status,
        startedAt: subscription.startedAt,
        expiresAt: subscription.expiresAt,
        plan: subscription.plan,
      } : null,
      entitlements: subscription?.plan.entitlements ?? { tier: 'FREE' },
      active: Boolean(current),
      paymentProviderConfigured: false,
    },
  })
})

router.get('/me/library', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id }
  const [items, total] = await Promise.all([
    prisma.readingProgress.findMany({
      where,
      ...paginationArgs(query),
      orderBy: { lastOpenedAt: 'desc' },
      include: { book: { include: { authors: { orderBy: { position: 'asc' }, include: { author: true } }, coverAsset: true } } },
    }),
    prisma.readingProgress.count({ where }),
  ])
  return res.json(pageResult(items.map(({ book, ...progress }) => ({
    ...progress,
    book: {
      id: book.id, title: book.title, slug: book.slug, language: book.language, isPremium: book.isPremium,
      coverUrl: book.coverAsset?.status === 'READY' ? `/api/v1/books/${book.id}/cover` : null,
      authors: book.authors.map(({ author }) => ({ id: author.id, name: author.name })),
    },
  })), total, query))
})

router.get('/me/favorites', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id }
  const [items, total] = await Promise.all([
    prisma.favorite.findMany({
      where,
      ...paginationArgs(query),
      orderBy: { createdAt: 'desc' },
      include: { book: { include: { authors: { orderBy: { position: 'asc' }, include: { author: true } }, coverAsset: true } } },
    }),
    prisma.favorite.count({ where }),
  ])
  return res.json(pageResult(items.map(({ book, createdAt }) => ({
    id: book.id, title: book.title, slug: book.slug, language: book.language, isPremium: book.isPremium, savedAt: createdAt,
    coverUrl: book.coverAsset?.status === 'READY' ? `/api/v1/books/${book.id}/cover` : null,
    authors: book.authors.map(({ author }) => ({ id: author.id, name: author.name })),
  })), total, query))
})

router.get('/me/history', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id }
  const [items, total] = await Promise.all([
    prisma.readingHistory.findMany({
      where,
      ...paginationArgs(query),
      orderBy: { lastReadAt: 'desc' },
      include: { book: { select: { id: true, title: true, slug: true, language: true, isPremium: true, coverAsset: { select: { status: true } } } } },
    }),
    prisma.readingHistory.count({ where }),
  ])
  return res.json(pageResult(items.map(({ book, ...history }) => ({
    ...history,
    book: { ...book, coverUrl: book.coverAsset?.status === 'READY' ? `/api/v1/books/${book.id}/cover` : null, coverAsset: undefined },
  })), total, query))
})

router.get('/me/goals', async (req, res) => {
  const goals = await prisma.readingGoal.findMany({ where: { userId: req.auth.id }, orderBy: { periodStart: 'desc' }, take: 30 })
  return res.json({ data: goals })
})

router.put('/me/goals', validate({
  body: z.object({
    targetMins: z.number().int().min(1).max(1440),
    periodStart: z.coerce.date(),
    periodEnd: z.coerce.date(),
  }).refine((value) => value.periodEnd > value.periodStart, 'periodEnd must be after periodStart'),
}), async (req, res) => {
  const { targetMins, periodStart, periodEnd } = req.validated.body
  const goal = await prisma.readingGoal.upsert({
    where: { userId_periodStart: { userId: req.auth.id, periodStart } },
    create: { userId: req.auth.id, targetMins, periodStart, periodEnd },
    update: { targetMins, periodEnd },
  })
  return res.json({ data: goal })
})

router.get('/me/statistics', async (req, res) => {
  const since = new Date()
  since.setUTCDate(since.getUTCDate() - 365)
  const [reading, listening, booksRead, sessions] = await Promise.all([
    prisma.studySession.aggregate({ where: { userId: req.auth.id, mode: 'READING', startedAt: { gte: since } }, _sum: { durationSeconds: true }, _count: { _all: true } }),
    prisma.studySession.aggregate({ where: { userId: req.auth.id, mode: 'LISTENING', startedAt: { gte: since } }, _sum: { durationSeconds: true }, _count: { _all: true } }),
    prisma.readingProgress.count({ where: { userId: req.auth.id, percentage: { gte: 99 } } }),
    prisma.studySession.findMany({ where: { userId: req.auth.id, startedAt: { gte: since } }, select: { startedAt: true }, orderBy: { startedAt: 'desc' } }),
  ])
  const uniqueDays = [...new Set(sessions.map(({ startedAt }) => startedAt.toISOString().slice(0, 10)))]
  let streakDays = 0
  const date = new Date()
  date.setUTCHours(0, 0, 0, 0)
  const today = date.toISOString().slice(0, 10)
  const yesterdayDate = new Date(date)
  yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1)
  const yesterday = yesterdayDate.toISOString().slice(0, 10)
  let cursor = uniqueDays.includes(today) ? date : uniqueDays.includes(yesterday) ? yesterdayDate : null
  while (cursor && uniqueDays.includes(cursor.toISOString().slice(0, 10))) {
    streakDays += 1
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return res.json({
    data: {
      readingSeconds: reading._sum.durationSeconds || 0,
      readingSessions: reading._count._all,
      listeningSeconds: listening._sum.durationSeconds || 0,
      listeningSessions: listening._count._all,
      booksCompleted: booksRead,
      streakDays,
      activeDays: uniqueDays.length,
    },
  })
})

router.get('/me/notifications', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id }
  const [items, total] = await Promise.all([
    prisma.notification.findMany({ where, ...paginationArgs(query), orderBy: { createdAt: 'desc' } }),
    prisma.notification.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.patch('/me/notifications/:id/read', validate({ params: z.object({ id: z.string().uuid() }) }), async (req, res) => {
  const updated = await prisma.notification.updateMany({
    where: { id: req.validated.params.id, userId: req.auth.id },
    data: { readAt: new Date() },
  })
  if (updated.count === 0) return res.status(204).end()
  return res.json({ data: { read: true } })
})

module.exports = router
