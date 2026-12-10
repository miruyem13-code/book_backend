const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { canAccessBook } = require('../lib/entitlements')

const router = Router()
router.use(authenticate)

router.get('/:chapterId', validate({
  params: z.object({ chapterId: z.string().uuid() }),
}), async (req, res) => {
  const chapter = await prisma.chapter.findUnique({
    where: { id: req.validated.params.chapterId },
    include: { book: true, content: { select: { id: true, text: true, checksum: true, version: true, updatedAt: true } } },
  })
  if (!chapter || chapter.book.status !== 'PUBLISHED') throw new AppError(404, 'CHAPTER_NOT_FOUND', 'Chapter not found')
  if (!(await canAccessBook(req.auth.id, chapter.book)) && !['ADMIN', 'SUPERADMIN'].includes(req.auth.role)) {
    throw new AppError(403, 'PREMIUM_REQUIRED', 'An active premium subscription is required')
  }
  if (!chapter.content) throw new AppError(404, 'CHAPTER_CONTENT_NOT_FOUND', 'Chapter text is not available')
  return res.json({
    data: {
      id: chapter.id,
      bookId: chapter.bookId,
      title: chapter.title,
      position: chapter.position,
      text: chapter.content.text,
      contentVersion: chapter.content.version,
      checksum: chapter.content.checksum,
      updatedAt: chapter.content.updatedAt,
    },
  })
})

module.exports = router
