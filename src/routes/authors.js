const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')

const router = Router()
const querySchema = paginationQuery.extend({ search: z.string().trim().max(120).optional() })

router.get('/', validate({ query: querySchema }), async (req, res) => {
  const query = req.validated.query
  const where = query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}
  const [items, total] = await Promise.all([
    prisma.author.findMany({
      where,
      ...paginationArgs(query),
      orderBy: { name: 'asc' },
      include: { books: { where: { book: { status: 'PUBLISHED' } }, select: { bookId: true } } },
    }),
    prisma.author.count({ where }),
  ])
  return res.json(pageResult(items.map(({ books, ...author }) => ({ ...author, bookCount: books.length })), total, query))
})

router.get('/:id', validate({ params: z.object({ id: z.string().trim().min(1).max(180) }) }), async (req, res) => {
  const value = req.validated.params.id
  const author = await prisma.author.findFirst({
    where: /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value) ? { id: value } : { slug: value },
    include: {
      books: {
        where: { book: { status: 'PUBLISHED' } },
        orderBy: { position: 'asc' },
        include: { book: { include: { authors: { include: { author: true } }, categories: { include: { category: true } }, coverAsset: true, contentAsset: true, audioFiles: { include: { asset: true } } } } },
      },
    },
  })
  if (!author) throw new AppError(404, 'AUTHOR_NOT_FOUND', 'Author not found')
  return res.json({
    data: {
      id: author.id, name: author.name, slug: author.slug, bio: author.bio,
      imageUrl: author.imageUrl, language: author.language,
      books: author.books.map(({ book }) => ({
        id: book.id, title: book.title, slug: book.slug, language: book.language,
        isPremium: book.isPremium,
        coverUrl: book.coverAsset?.status === 'READY' ? `/api/v1/books/${book.id}/cover` : null,
        hasEbook: book.contentAsset?.status === 'READY',
        hasAudio: book.audioFiles.some((audio) => audio.asset.status === 'READY'),
      })),
    },
  })
})

module.exports = router
