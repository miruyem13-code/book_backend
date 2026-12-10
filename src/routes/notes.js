const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')

const router = Router()
router.use(authenticate)

router.get('/', validate({ query: paginationQuery.extend({ bookId: z.string().uuid().optional() }) }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id, ...(query.bookId ? { bookId: query.bookId } : {}) }
  const [items, total] = await Promise.all([
    prisma.note.findMany({ where, ...paginationArgs(query), orderBy: { updatedAt: 'desc' }, include: { book: { select: { id: true, title: true } } } }),
    prisma.note.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.post('/', validate({
  body: z.object({
    bookId: z.string().uuid(),
    chapterId: z.string().uuid().optional().nullable(),
    highlightId: z.string().uuid().optional().nullable(),
    position: z.string().max(512).optional().nullable(),
    body: z.string().trim().min(1).max(10000),
  }),
}), async (req, res) => {
  const input = req.validated.body
  const book = await prisma.book.findFirst({ where: { id: input.bookId, status: 'PUBLISHED' }, select: { id: true } })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  if (input.chapterId && !await prisma.chapter.findFirst({ where: { id: input.chapterId, bookId: input.bookId }, select: { id: true } })) {
    throw new AppError(400, 'INVALID_CHAPTER', 'The chapter does not belong to this book')
  }
  if (input.highlightId && !await prisma.highlight.findFirst({ where: { id: input.highlightId, userId: req.auth.id, bookId: input.bookId }, select: { id: true } })) {
    throw new AppError(400, 'INVALID_HIGHLIGHT', 'The highlight does not belong to this user and book')
  }
  const note = await prisma.note.create({ data: { ...input, userId: req.auth.id } })
  return res.status(201).json({ data: note })
})

router.patch('/:id', validate({
  params: z.object({ id: z.string().uuid() }),
  body: z.object({ body: z.string().trim().min(1).max(10000) }),
}), async (req, res) => {
  const updated = await prisma.note.updateMany({
    where: { id: req.validated.params.id, userId: req.auth.id },
    data: req.validated.body,
  })
  if (!updated.count) throw new AppError(404, 'NOTE_NOT_FOUND', 'Note not found')
  return res.json({ data: await prisma.note.findUnique({ where: { id: req.validated.params.id } }) })
})

router.delete('/:id', validate({ params: z.object({ id: z.string().uuid() }) }), async (req, res) => {
  await prisma.note.deleteMany({ where: { id: req.validated.params.id, userId: req.auth.id } })
  return res.status(204).end()
})

module.exports = router
