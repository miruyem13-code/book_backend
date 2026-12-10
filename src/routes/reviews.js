const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')

const router = Router()

router.get('/books/:bookId', validate({
  params: z.object({ bookId: z.string().uuid() }),
  query: paginationQuery,
}), async (req, res) => {
  const { bookId } = req.validated.params
  const query = req.validated.query
  const where = { bookId, isVisible: true, book: { status: 'PUBLISHED' } }
  const [items, total, aggregate] = await Promise.all([
    prisma.review.findMany({
      where, ...paginationArgs(query), orderBy: { createdAt: 'desc' },
      select: { id: true, rating: true, body: true, createdAt: true, user: { select: { id: true, name: true, avatarUrl: true } } },
    }),
    prisma.review.count({ where }),
    prisma.review.aggregate({ where, _avg: { rating: true } }),
  ])
  return res.json({ ...pageResult(items, total, query), averageRating: aggregate._avg.rating })
})

router.put('/books/:bookId', authenticate, validate({
  params: z.object({ bookId: z.string().uuid() }),
  body: z.object({ rating: z.number().int().min(1).max(5), body: z.string().trim().max(4000).optional().nullable() }),
}), async (req, res) => {
  const { bookId } = req.validated.params
  const book = await prisma.book.findFirst({ where: { id: bookId, status: 'PUBLISHED' }, select: { id: true } })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  const review = await prisma.review.upsert({
    where: { userId_bookId: { userId: req.auth.id, bookId } },
    create: { userId: req.auth.id, bookId, ...req.validated.body },
    update: { ...req.validated.body },
  })
  return res.json({ data: review })
})

router.delete('/books/:bookId', authenticate, validate({
  params: z.object({ bookId: z.string().uuid() }),
}), async (req, res) => {
  await prisma.review.deleteMany({ where: { userId: req.auth.id, bookId: req.validated.params.bookId } })
  return res.status(204).end()
})

module.exports = router
