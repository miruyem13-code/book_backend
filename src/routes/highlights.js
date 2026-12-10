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
    prisma.highlight.findMany({ where, ...paginationArgs(query), orderBy: { createdAt: 'desc' }, include: { book: { select: { id: true, title: true } } } }),
    prisma.highlight.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.post('/', validate({
  body: z.object({
    bookId: z.string().uuid(),
    chapterId: z.string().uuid().optional().nullable(),
    startOffset: z.number().int().min(0),
    endOffset: z.number().int().positive(),
    selectedText: z.string().min(1).max(4000),
    color: z.enum(['gold', 'olive', 'rust', 'blue']).default('gold'),
  }).refine((value) => value.endOffset > value.startOffset, 'endOffset must be after startOffset'),
}), async (req, res) => {
  const input = req.validated.body
  const book = await prisma.book.findFirst({ where: { id: input.bookId, status: 'PUBLISHED' } })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  if (input.chapterId && !await prisma.chapter.findFirst({ where: { id: input.chapterId, bookId: input.bookId }, select: { id: true } })) {
    throw new AppError(400, 'INVALID_CHAPTER', 'The chapter does not belong to this book')
  }
  const highlight = await prisma.highlight.create({ data: { ...input, userId: req.auth.id } })
  return res.status(201).json({ data: highlight })
})

router.patch('/:id', validate({
  params: z.object({ id: z.string().uuid() }),
  body: z.object({ color: z.enum(['gold', 'olive', 'rust', 'blue']) }),
}), async (req, res) => {
  const result = await prisma.highlight.updateMany({
    where: { id: req.validated.params.id, userId: req.auth.id },
    data: req.validated.body,
  })
  if (!result.count) throw new AppError(404, 'HIGHLIGHT_NOT_FOUND', 'Highlight not found')
  const item = await prisma.highlight.findUnique({ where: { id: req.validated.params.id } })
  return res.json({ data: item })
})

router.delete('/:id', validate({ params: z.object({ id: z.string().uuid() }) }), async (req, res) => {
  await prisma.highlight.deleteMany({ where: { id: req.validated.params.id, userId: req.auth.id } })
  return res.status(204).end()
})

module.exports = router
