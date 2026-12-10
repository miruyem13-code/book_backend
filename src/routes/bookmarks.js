const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')

const router = Router()
router.use(authenticate)

router.get('/', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id }
  const [items, total] = await Promise.all([
    prisma.bookmark.findMany({
      where, ...paginationArgs(query), orderBy: { updatedAt: 'desc' },
      include: { book: { select: { id: true, title: true, slug: true } } },
    }),
    prisma.bookmark.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.post('/', validate({
  body: z.object({
    bookId: z.string().uuid(),
    chapterId: z.string().uuid().optional().nullable(),
    position: z.string().trim().min(1).max(512),
    label: z.string().trim().max(160).optional().nullable(),
  }),
}), async (req, res) => {
  const { bookId, chapterId, position, label } = req.validated.body
  const book = await prisma.book.findFirst({ where: { id: bookId, status: 'PUBLISHED' } })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  if (chapterId && !await prisma.chapter.findFirst({ where: { id: chapterId, bookId }, select: { id: true } })) {
    throw new AppError(400, 'INVALID_CHAPTER', 'The chapter does not belong to this book')
  }
  const bookmark = await prisma.bookmark.upsert({
    where: { userId_bookId_position: { userId: req.auth.id, bookId, position } },
    create: { userId: req.auth.id, bookId, chapterId, position, label },
    update: { chapterId, label },
  })
  return res.status(201).json({ data: bookmark })
})

router.delete('/:id', validate({ params: z.object({ id: z.string().uuid() }) }), async (req, res) => {
  await prisma.bookmark.deleteMany({ where: { id: req.validated.params.id, userId: req.auth.id } })
  return res.status(204).end()
})

module.exports = router
