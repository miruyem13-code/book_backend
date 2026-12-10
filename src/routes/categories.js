const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')

const router = Router()

router.get('/', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const [categories, total] = await Promise.all([
    prisma.category.findMany({
      ...paginationArgs(query),
      orderBy: { name: 'asc' },
      include: { books: { where: { book: { status: 'PUBLISHED' } }, select: { bookId: true } } },
    }),
    prisma.category.count(),
  ])
  return res.json(pageResult(categories.map(({ books, ...category }) => ({ ...category, bookCount: books.length })), total, query))
})

router.get('/:slug/books', validate({
  params: z.object({ slug: z.string().trim().min(1).max(120) }),
  query: paginationQuery,
}), async (req, res) => {
  const category = await prisma.category.findUnique({ where: { slug: req.validated.params.slug } })
  if (!category) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found')
  const query = req.validated.query
  const where = { status: 'PUBLISHED', categories: { some: { categoryId: category.id } } }
  const [items, total] = await Promise.all([
    prisma.book.findMany({
      where,
      ...paginationArgs(query),
      orderBy: { publishedAt: 'desc' },
      select: {
        id: true, title: true, slug: true, language: true, isPremium: true,
        coverAsset: { select: { status: true } },
        contentAsset: { select: { status: true } },
        audioFiles: { select: { asset: { select: { status: true } } } },
        authors: { orderBy: { position: 'asc' }, select: { author: { select: { id: true, name: true, slug: true } } } },
      },
    }),
    prisma.book.count({ where }),
  ])
  return res.json(pageResult(items.map((book) => ({
    ...book,
    coverUrl: book.coverAsset?.status === 'READY' ? `/api/v1/books/${book.id}/cover` : null,
    hasEbook: book.contentAsset?.status === 'READY',
    hasAudio: book.audioFiles.some((audio) => audio.asset.status === 'READY'),
    authors: book.authors.map(({ author }) => author),
    coverAsset: undefined,
    contentAsset: undefined,
    audioFiles: undefined,
  })), total, query))
})

module.exports = router
