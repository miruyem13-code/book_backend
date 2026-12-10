const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { validate } = require('../middleware/validate')
const { authenticate } = require('../middleware/auth')
const { AppError } = require('../lib/errors')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')
const { canAccessBook } = require('../lib/entitlements')
const { createDownloadUrl } = require('../lib/storage')

const router = Router()
const listQuery = paginationQuery.extend({
  search: z.string().trim().max(120).optional(),
  language: z.enum(['uz', 'en', 'ru']).optional(),
  category: z.string().trim().max(120).optional(),
  sort: z.enum(['popular', 'newest', 'rating']).default('popular'),
  premium: z.enum(['true', 'false']).optional(),
  format: z.enum(['ebook', 'audio']).optional(),
})
const idParams = z.object({ id: z.string().trim().min(1).max(320) })
const idUuidParams = z.object({ id: z.string().uuid() })

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function bookWhere(id) {
  return UUID_PATTERN.test(id) ? { id } : { slug: id }
}

function publicBook(book, rating) {
  const audio = (book.audioFiles || []).filter((item) => item.asset?.status === 'READY')
  return {
    id: book.id,
    title: book.title,
    subtitle: book.subtitle,
    slug: book.slug,
    description: book.description,
    language: book.language,
    isPremium: book.isPremium,
    publishedAt: book.publishedAt,
    coverUrl: book.coverAsset?.status === 'READY' ? `/api/v1/books/${book.id}/cover` : null,
    hasEbook: book.contentAsset?.status === 'READY',
    hasAudio: audio.length > 0,
    audioLanguages: audio.map((item) => item.language),
    audioFiles: audio.map((item) => ({ id: item.id, language: item.language, durationSec: item.durationSec })),
    authors: (book.authors || []).map(({ author }) => ({ id: author.id, name: author.name, slug: author.slug })),
    categories: (book.categories || []).map(({ category }) => ({ id: category.id, name: category.name, slug: category.slug })),
    averageRating: rating?.average ?? null,
    reviewCount: rating?.count ?? 0,
    createdAt: book.createdAt,
  }
}

function bookIncludes() {
  return {
    coverAsset: { select: { id: true, objectKey: true, mimeType: true, status: true } },
    contentAsset: { select: { id: true, objectKey: true, mimeType: true, status: true } },
    authors: { orderBy: { position: 'asc' }, include: { author: { select: { id: true, name: true, slug: true } } } },
    categories: { include: { category: { select: { id: true, name: true, slug: true } } } },
    audioFiles: { orderBy: { language: 'asc' }, select: { id: true, language: true, durationSec: true, asset: { select: { status: true } } } },
  }
}

async function ratingsFor(bookIds) {
  if (!bookIds.length) return new Map()
  const ratings = await prisma.review.groupBy({
    by: ['bookId'],
    where: { bookId: { in: bookIds } },
    _avg: { rating: true },
    _count: { _all: true },
  })
  return new Map(ratings.map((item) => [item.bookId, { average: item._avg.rating, count: item._count._all }]))
}

router.get('/', validate({ query: listQuery }), async (req, res) => {
  const query = req.validated.query
  const where = { status: 'PUBLISHED' }
  if (query.language) where.language = query.language
  if (query.premium !== undefined) where.isPremium = query.premium === 'true'
  if (query.category) where.categories = { some: { category: { slug: query.category } } }
  if (query.format === 'ebook') where.contentAsset = { is: { status: 'READY' } }
  if (query.format === 'audio') where.audioFiles = { some: { asset: { status: 'READY' } } }
  if (query.search) {
    where.OR = [
      { title: { contains: query.search, mode: 'insensitive' } },
      { subtitle: { contains: query.search, mode: 'insensitive' } },
      { authors: { some: { author: { name: { contains: query.search, mode: 'insensitive' } } } } },
    ]
  }

  const [total, records] = await Promise.all([
    prisma.book.count({ where }),
    prisma.book.findMany({
      where,
      ...paginationArgs(query),
      include: bookIncludes(),
      orderBy: query.sort === 'newest'
        ? [{ publishedAt: 'desc' }, { createdAt: 'desc' }]
        : query.sort === 'rating'
          ? [{ reviews: { _count: 'desc' } }, { createdAt: 'desc' }]
          : [{ favorites: { _count: 'desc' } }, { createdAt: 'desc' }],
    }),
  ])
  const ratingMap = await ratingsFor(records.map((book) => book.id))
  return res.json(pageResult(records.map((book) => publicBook(book, ratingMap.get(book.id))), total, query))
})

router.get('/:id/cover', validate({ params: idParams }), async (req, res) => {
  const book = await prisma.book.findFirst({
    where: { ...bookWhere(req.validated.params.id), status: 'PUBLISHED' },
    select: { coverAsset: { select: { objectKey: true, mimeType: true, status: true } } },
  })
  if (!book?.coverAsset || book.coverAsset.status !== 'READY') throw new AppError(404, 'COVER_NOT_FOUND', 'Book cover not found')
  return res.redirect(302, await createDownloadUrl(book.coverAsset, 300))
})

router.get('/:id/asset-url', authenticate, validate({
  params: idParams,
  query: z.object({ kind: z.enum(['BOOK_CONTENT', 'AUDIO']) }),
}), async (req, res) => {
  const book = await prisma.book.findFirst({
    where: { ...bookWhere(req.validated.params.id), status: 'PUBLISHED' },
    include: {
      contentAsset: true,
      audioFiles: { include: { asset: true }, orderBy: { language: 'asc' } },
    },
  })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  if (!['ADMIN', 'SUPERADMIN'].includes(req.auth.role) && !(await canAccessBook(req.auth.id, book))) {
    throw new AppError(403, 'PREMIUM_REQUIRED', 'An active premium subscription is required')
  }
  const kind = req.validated.query.kind
  const asset = kind === 'BOOK_CONTENT'
    ? book.contentAsset
    : book.audioFiles.find((item) => item.asset.status === 'READY')?.asset
  if (!asset || asset.status !== 'READY') throw new AppError(404, 'ASSET_NOT_FOUND', 'The requested media is not available')
  return res.json({ data: { url: await createDownloadUrl(asset), expiresIn: 300, mimeType: asset.mimeType } })
})

router.get('/:id', validate({ params: idParams }), async (req, res) => {
  const book = await prisma.book.findFirst({
    where: { ...bookWhere(req.validated.params.id), status: 'PUBLISHED' },
    include: {
      ...bookIncludes(),
      chapters: { orderBy: { position: 'asc' }, select: { id: true, title: true, position: true } },
    },
  })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  const ratingMap = await ratingsFor([book.id])
  return res.json({ data: { ...publicBook(book, ratingMap.get(book.id)), chapters: book.chapters } })
})

module.exports = router
