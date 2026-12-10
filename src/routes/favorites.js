const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')
const { AppError } = require('../lib/errors')

const router = Router()
router.use(authenticate)

router.get('/', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const where = { userId: req.auth.id, book: { status: 'PUBLISHED' } }
  const [items, total] = await Promise.all([
    prisma.favorite.findMany({
      where, ...paginationArgs(query), orderBy: { createdAt: 'desc' },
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

router.put('/:bookId', validate({ params: z.object({ bookId: z.string().uuid() }) }), async (req, res) => {
  const book = await prisma.book.findFirst({ where: { id: req.validated.params.bookId, status: 'PUBLISHED' }, select: { id: true } })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  const favorite = await prisma.favorite.upsert({
    where: { userId_bookId: { userId: req.auth.id, bookId: book.id } },
    create: { userId: req.auth.id, bookId: book.id },
    update: {},
  })
  return res.status(200).json({ data: favorite })
})

router.delete('/:bookId', validate({ params: z.object({ bookId: z.string().uuid() }) }), async (req, res) => {
  await prisma.favorite.deleteMany({ where: { userId: req.auth.id, bookId: req.validated.params.bookId } })
  return res.status(204).end()
})

module.exports = router
