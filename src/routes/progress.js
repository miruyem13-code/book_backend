const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { canAccessBook } = require('../lib/entitlements')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')

const router = Router()
router.use(authenticate)

const uuid = z.string().uuid()
const readingProgressSchema = z.object({
  position: z.string().trim().min(1).max(512),
  chapterId: uuid.optional().nullable(),
  page: z.number().int().positive().optional().nullable(),
  percentage: z.number().min(0).max(100).optional(),
  force: z.boolean().default(false),
})
const listeningProgressSchema = z.object({
  positionSec: z.number().int().min(0).max(7_776_000),
  durationSec: z.number().int().positive().max(7_776_000).optional().nullable(),
  audioFileId: uuid.optional().nullable(),
  chapterId: uuid.optional().nullable(),
  force: z.boolean().default(false),
})

async function findAccessibleBook(bookId, userId) {
  const book = await prisma.book.findFirst({ where: { id: bookId, status: 'PUBLISHED' } })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  if (!(await canAccessBook(userId, book))) throw new AppError(403, 'PREMIUM_REQUIRED', 'An active premium subscription is required')
  return book
}

router.put('/reading/:bookId', validate({ params: z.object({ bookId: uuid }), body: readingProgressSchema }), async (req, res) => {
  const { bookId } = req.validated.params
  const progress = req.validated.body
  const book = await findAccessibleBook(bookId, req.auth.id)
  if (progress.chapterId) {
    const chapter = await prisma.chapter.findFirst({ where: { id: progress.chapterId, bookId: book.id }, select: { id: true } })
    if (!chapter) throw new AppError(400, 'INVALID_CHAPTER', 'The chapter does not belong to this book')
  }
  const now = new Date()
  const existing = await prisma.readingProgress.findUnique({ where: { userId_bookId: { userId: req.auth.id, bookId } } })
  let saved = true
  if (existing && !progress.force && now.getTime() - existing.lastWriteAt.getTime() < 5000) {
    saved = false
  } else if (existing) {
    const result = await prisma.readingProgress.updateMany({
      where: { id: existing.id, lastWriteAt: existing.lastWriteAt },
      data: {
        position: progress.position, chapterId: progress.chapterId ?? null, page: progress.page ?? null,
        percentage: progress.percentage ?? existing.percentage, lastOpenedAt: now, lastWriteAt: now,
      },
    })
    saved = result.count === 1
  } else {
    try {
      await prisma.readingProgress.create({
        data: {
          userId: req.auth.id, bookId, position: progress.position,
          chapterId: progress.chapterId ?? null, page: progress.page ?? null,
          percentage: progress.percentage ?? 0, lastOpenedAt: now, lastWriteAt: now,
        },
      })
    } catch (error) {
      if (error.code !== 'P2002') throw error
      saved = false
    }
  }
  if (saved) {
    await prisma.readingHistory.upsert({
      where: { userId_bookId: { userId: req.auth.id, bookId } },
      create: { userId: req.auth.id, bookId, firstReadAt: now, lastReadAt: now },
      update: { lastReadAt: now },
    })
  }
  return res.json({ data: { saved, lastOpenedAt: saved ? now : existing?.lastOpenedAt ?? now } })
})

router.get('/reading', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id }
  const [items, total] = await Promise.all([
    prisma.readingProgress.findMany({
      where, ...paginationArgs(query), orderBy: { lastOpenedAt: 'desc' },
      include: { book: { select: { id: true, title: true, slug: true, language: true, isPremium: true } } },
    }),
    prisma.readingProgress.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.put('/listening/:bookId', validate({ params: z.object({ bookId: uuid }), body: listeningProgressSchema }), async (req, res) => {
  const { bookId } = req.validated.params
  const progress = req.validated.body
  const book = await findAccessibleBook(bookId, req.auth.id)
  if (progress.audioFileId) {
    const audio = await prisma.audioFile.findFirst({ where: { id: progress.audioFileId, bookId, asset: { status: 'READY' } }, select: { id: true, durationSec: true } })
    if (!audio) throw new AppError(400, 'INVALID_AUDIO_FILE', 'The audio file does not belong to this book')
    if (audio.durationSec && progress.positionSec > audio.durationSec) throw new AppError(400, 'INVALID_POSITION', 'The listening position exceeds the audio duration')
  }
  if (progress.chapterId) {
    const chapter = await prisma.audioChapter.findFirst({ where: { id: progress.chapterId, audioFile: { bookId } }, select: { id: true } })
    if (!chapter) throw new AppError(400, 'INVALID_AUDIO_CHAPTER', 'The audio chapter does not belong to this book')
  }
  const now = new Date()
  const existing = await prisma.listeningProgress.findUnique({ where: { userId_bookId: { userId: req.auth.id, bookId } } })
  let saved = true
  if (existing && !progress.force && now.getTime() - existing.lastWriteAt.getTime() < 5000) {
    saved = false
  } else {
    const data = {
      audioFileId: progress.audioFileId ?? null, chapterId: progress.chapterId ?? null,
      positionSec: progress.positionSec, durationSec: progress.durationSec ?? null, lastOpenedAt: now, lastWriteAt: now,
    }
    if (existing) {
      const result = await prisma.listeningProgress.updateMany({ where: { id: existing.id, lastWriteAt: existing.lastWriteAt }, data })
      saved = result.count === 1
    } else {
      try {
        await prisma.listeningProgress.create({ data: { ...data, userId: req.auth.id, bookId } })
      } catch (error) {
        if (error.code !== 'P2002') throw error
        saved = false
      }
    }
  }
  return res.json({ data: { saved, lastOpenedAt: saved ? now : existing?.lastOpenedAt ?? now } })
})

router.get('/listening', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id }
  const [items, total] = await Promise.all([
    prisma.listeningProgress.findMany({
      where, ...paginationArgs(query), orderBy: { lastOpenedAt: 'desc' },
      include: { book: { select: { id: true, title: true, slug: true, language: true, isPremium: true } } },
    }),
    prisma.listeningProgress.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

// Single-book lookups let the reader and player resume where the member stopped.
router.get('/reading/:bookId', validate({ params: z.object({ bookId: uuid }) }), async (req, res) => {
  const progress = await prisma.readingProgress.findUnique({
    where: { userId_bookId: { userId: req.auth.id, bookId: req.validated.params.bookId } },
    select: { position: true, page: true, percentage: true, chapterId: true, lastOpenedAt: true },
  })
  return res.json({ data: progress })
})

router.get('/listening/:bookId', validate({ params: z.object({ bookId: uuid }) }), async (req, res) => {
  const progress = await prisma.listeningProgress.findUnique({
    where: { userId_bookId: { userId: req.auth.id, bookId: req.validated.params.bookId } },
    select: { positionSec: true, durationSec: true, audioFileId: true, chapterId: true, lastOpenedAt: true },
  })
  return res.json({ data: progress })
})

router.post('/sessions', validate({
  body: z.object({
    bookId: uuid,
    mode: z.enum(['READING', 'LISTENING']),
    clientEventId: uuid,
    durationSeconds: z.number().int().min(1).max(3600),
  }),
}), async (req, res) => {
  const { bookId, mode, clientEventId, durationSeconds } = req.validated.body
  await findAccessibleBook(bookId, req.auth.id)
  const session = await prisma.studySession.upsert({
    where: { userId_clientEventId: { userId: req.auth.id, clientEventId } },
    create: { userId: req.auth.id, bookId, mode, clientEventId, durationSeconds },
    update: {},
  })
  return res.status(201).json({ data: session })
})

router.get('/sessions', validate({ query: paginationQuery.extend({ mode: z.enum(['READING', 'LISTENING']).optional() }) }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id, ...(query.mode ? { mode: query.mode } : {}) }
  const [items, total] = await Promise.all([
    prisma.studySession.findMany({ where, ...paginationArgs(query), orderBy: { startedAt: 'desc' } }),
    prisma.studySession.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

module.exports = router
