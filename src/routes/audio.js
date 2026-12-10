const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { canAccessBook } = require('../lib/entitlements')
const { createDownloadUrl } = require('../lib/storage')

const router = Router()
router.use(authenticate)

router.get('/:audioFileId', validate({ params: z.object({ audioFileId: z.string().uuid() }) }), async (req, res) => {
  const audio = await prisma.audioFile.findUnique({
    where: { id: req.validated.params.audioFileId },
    include: {
      asset: { select: { id: true, status: true } },
      book: { select: { id: true, title: true, status: true, isPremium: true } },
      chapters: { orderBy: { position: 'asc' } },
    },
  })
  if (!audio || audio.asset.status !== 'READY' || audio.book.status !== 'PUBLISHED') {
    throw new AppError(404, 'AUDIO_NOT_FOUND', 'Audio file not found')
  }
  if (!(await canAccessBook(req.auth.id, audio.book)) && !['ADMIN', 'SUPERADMIN'].includes(req.auth.role)) {
    throw new AppError(403, 'PREMIUM_REQUIRED', 'An active premium subscription is required')
  }
  return res.json({ data: {
    id: audio.id, bookId: audio.bookId, language: audio.language, durationSec: audio.durationSec,
    chapters: audio.chapters,
  } })
})

router.get('/:audioFileId/url', validate({ params: z.object({ audioFileId: z.string().uuid() }) }), async (req, res) => {
  const audio = await prisma.audioFile.findUnique({
    where: { id: req.validated.params.audioFileId },
    include: { asset: true, book: { select: { status: true, isPremium: true } } },
  })
  if (!audio || audio.asset.status !== 'READY' || audio.book.status !== 'PUBLISHED') {
    throw new AppError(404, 'AUDIO_NOT_FOUND', 'Audio file not found')
  }
  if (!(await canAccessBook(req.auth.id, audio.book)) && !['ADMIN', 'SUPERADMIN'].includes(req.auth.role)) {
    throw new AppError(403, 'PREMIUM_REQUIRED', 'An active premium subscription is required')
  }
  return res.json({ data: { url: await createDownloadUrl(audio.asset), expiresIn: 300, mimeType: audio.asset.mimeType } })
})

router.get('/:audioFileId/sync/:chapterId', validate({
  params: z.object({ audioFileId: z.string().uuid(), chapterId: z.string().uuid() }),
}), async (req, res) => {
  const audio = await prisma.audioFile.findUnique({
    where: { id: req.validated.params.audioFileId },
    select: { id: true, bookId: true, asset: { select: { status: true } }, book: { select: { status: true, isPremium: true } } },
  })
  if (!audio || audio.asset.status !== 'READY' || audio.book.status !== 'PUBLISHED') throw new AppError(404, 'AUDIO_NOT_FOUND', 'Audio file not found')
  if (!(await canAccessBook(req.auth.id, audio.book)) && !['ADMIN', 'SUPERADMIN'].includes(req.auth.role)) {
    throw new AppError(403, 'PREMIUM_REQUIRED', 'An active premium subscription is required')
  }
  const points = await prisma.audioTextSync.findMany({
    where: { bookId: audio.bookId, chapterId: req.validated.params.chapterId, audioChapter: { audioFileId: audio.id } },
    orderBy: { audioStartMs: 'asc' },
  })
  return res.json({ data: { available: points.length > 0, points } })
})

module.exports = router
