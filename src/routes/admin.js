const { Router } = require('express')
const crypto = require('node:crypto')
const { z } = require('zod')
const { prisma } = require('../db')
const { authenticate, requireRole } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')
const { createUploadUrl, inspectObject, removeObject, getAudioMetadata } = require('../lib/storage')
const { validateUpload, verifyFileSignature } = require('../lib/asset-validation')
const { exactTextOccurrence } = require('../lib/vocabulary-offsets')

const router = Router()
router.use(authenticate, requireRole('ADMIN', 'SUPERADMIN'))

const { language, uuid, slugSchema, bookCreateInput, bookUpdateInput } = require('../lib/book-schemas')

function slugify(value) {
  const slug = value.normalize('NFKD').replace(/[\u0300-\u036f]/gu, '').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 300)
  return slug || `book-${crypto.randomUUID()}`
}

function bookAdminInclude() {
  return {
    authors: { orderBy: { position: 'asc' }, include: { author: true } },
    categories: { include: { category: true } },
    coverAsset: { select: { id: true, fileName: true, status: true, mimeType: true, sizeBytes: true } },
    contentAsset: { select: { id: true, fileName: true, status: true, mimeType: true, sizeBytes: true } },
    audioFiles: { include: { asset: { select: { status: true } }, chapters: { orderBy: { position: 'asc' } } } },
  }
}

async function validateBookAssets(input) {
  for (const [assetId, kind] of [[input.coverAssetId, 'COVER'], [input.contentAssetId, 'BOOK_CONTENT']]) {
    if (!assetId) continue
    const asset = await prisma.mediaAsset.findUnique({ where: { id: assetId }, select: { kind: true, status: true } })
    if (!asset || asset.kind !== kind || asset.status !== 'READY') {
      throw new AppError(400, 'INVALID_ASSET', `A ready ${kind.toLowerCase()} asset is required`)
    }
  }
}

async function setRelations(client, bookId, authorIds, categoryIds) {
  await Promise.all([
    client.bookAuthor.deleteMany({ where: { bookId } }),
    client.bookCategory.deleteMany({ where: { bookId } }),
  ])
  await Promise.all([
    ...authorIds.map((authorId, position) => client.bookAuthor.create({ data: { bookId, authorId, position } })),
    ...categoryIds.map((categoryId) => client.bookCategory.create({ data: { bookId, categoryId } })),
  ])
}

async function assertPublishable(book) {
  const hasEbook = book.contentAsset?.status === 'READY'
  const hasAudio = book.audioFiles?.some((audio) => audio.asset.status === 'READY')
  if (!hasEbook && !hasAudio) {
    throw new AppError(409, 'BOOK_HAS_NO_MEDIA', 'A book needs at least one approved ebook or audio file before publication')
  }
}

router.get('/overview', async (req, res) => {
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  const [users, books, published, pendingAssets, subscriptions, reviews, newUsers, drafts, blocked] = await Promise.all([
    prisma.user.count(),
    prisma.book.count(),
    prisma.book.count({ where: { status: 'PUBLISHED' } }),
    prisma.mediaAsset.count({ where: { status: 'PENDING' } }),
    prisma.subscription.count({ where: { status: 'ACTIVE' } }),
    prisma.review.count({ where: { isVisible: false } }),
    prisma.user.count({ where: { createdAt: { gte: weekAgo } } }),
    prisma.book.count({ where: { status: 'DRAFT' } }),
    prisma.user.count({ where: { isActive: false } }),
  ])
  return res.json({ data: { users, books, publishedBooks: published, pendingAssetReviews: pendingAssets, activeSubscriptions: subscriptions, pendingReviewModeration: reviews, newUsers7d: newUsers, draftBooks: drafts, blockedUsers: blocked } })
})

router.get('/books', validate({
  query: paginationQuery.extend({ status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(), search: z.string().trim().max(120).optional() }),
}), async (req, res) => {
  const query = req.validated.query
  const where = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.search ? { OR: [{ title: { contains: query.search, mode: 'insensitive' } }, { slug: { contains: query.search, mode: 'insensitive' } }] } : {}),
  }
  const [items, total] = await Promise.all([
    prisma.book.findMany({ where, ...paginationArgs(query), orderBy: { updatedAt: 'desc' }, include: bookAdminInclude() }),
    prisma.book.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.post('/books', validate({ body: bookCreateInput }), async (req, res) => {
  const { authorIds, categoryIds, ...input } = req.validated.body
  await validateBookAssets(input)
  const book = await prisma.$transaction(async (tx) => {
    const created = await tx.book.create({
      data: { ...input, slug: input.slug || slugify(input.title), createdById: req.auth.id },
    })
    await setRelations(tx, created.id, authorIds, categoryIds)
    return tx.book.findUnique({ where: { id: created.id }, include: bookAdminInclude() })
  })
  return res.status(201).json({ data: book })
})

router.get('/books/:id', validate({ params: z.object({ id: uuid }) }), async (req, res) => {
  const book = await prisma.book.findUnique({ where: { id: req.validated.params.id }, include: bookAdminInclude() })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  return res.json({ data: book })
})

router.patch('/books/:id', validate({
  params: z.object({ id: uuid }),
  body: bookUpdateInput.extend({ status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional() }),
}), async (req, res) => {
  const { authorIds, categoryIds, status, ...input } = req.validated.body
  const id = req.validated.params.id
  const existing = await prisma.book.findUnique({ where: { id }, include: { ...bookAdminInclude() } })
  if (!existing) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  await validateBookAssets(input)
  if (status === 'PUBLISHED') {
    await assertPublishable({
      contentAsset: Object.hasOwn(input, 'contentAssetId')
        ? (input.contentAssetId ? await prisma.mediaAsset.findUnique({ where: { id: input.contentAssetId }, select: { status: true } }) : null)
        : existing.contentAsset,
      audioFiles: existing.audioFiles,
    })
  }
  const data = {
    ...input,
    ...(status ? { status, publishedAt: status === 'PUBLISHED' ? (existing.publishedAt || new Date()) : null } : {}),
  }
  const updated = await prisma.$transaction(async (tx) => {
    await tx.book.update({ where: { id }, data })
    if (authorIds) await tx.bookAuthor.deleteMany({ where: { bookId: id } })
    if (categoryIds) await tx.bookCategory.deleteMany({ where: { bookId: id } })
    await Promise.all([
      ...(authorIds || []).map((authorId, position) => tx.bookAuthor.create({ data: { bookId: id, authorId, position } })),
      ...(categoryIds || []).map((categoryId) => tx.bookCategory.create({ data: { bookId: id, categoryId } })),
    ])
    return tx.book.findUnique({ where: { id }, include: bookAdminInclude() })
  })
  return res.json({ data: updated })
})

router.delete('/books/:id', validate({ params: z.object({ id: uuid }) }), async (req, res) => {
  const book = await prisma.book.findUnique({ where: { id: req.validated.params.id }, select: { id: true } })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  await prisma.book.update({ where: { id: book.id }, data: { status: 'ARCHIVED', publishedAt: null } })
  return res.status(204).end()
})

router.post('/uploads/presign', validate({
  body: z.object({
    kind: z.enum(['COVER', 'BOOK_CONTENT', 'AUDIO']),
    fileName: z.string(),
    mimeType: z.string().trim().toLowerCase(),
    sizeBytes: z.number().int().positive(),
  }),
}), async (req, res) => {
  const input = req.validated.body
  validateUpload(input.kind, input.mimeType, input.sizeBytes, input.fileName)
  const id = crypto.randomUUID()
  const safeFileName = input.fileName.replace(/[^a-zA-Z0-9._-]/gu, '_')
  const objectKey = `library/${input.kind.toLowerCase()}/${req.auth.id}/${id}/${safeFileName}`
  const asset = await prisma.mediaAsset.create({
    data: {
      id, ownerId: req.auth.id, objectKey, kind: input.kind, mimeType: input.mimeType,
      fileName: input.fileName, sizeBytes: BigInt(input.sizeBytes),
    },
  })
  try {
    const signed = await createUploadUrl(asset)
    return res.status(201).json({ data: { assetId: asset.id, objectKey, ...signed, requiredHeaders: { 'Content-Type': asset.mimeType } } })
  } catch (error) {
    await prisma.mediaAsset.delete({ where: { id: asset.id } })
    throw error
  }
})

router.post('/uploads/:assetId/complete', validate({
  params: z.object({ assetId: uuid }),
}), async (req, res) => {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: req.validated.params.assetId } })
  if (!asset || asset.ownerId !== req.auth.id) throw new AppError(404, 'ASSET_NOT_FOUND', 'Upload not found')
  if (asset.status !== 'PENDING') throw new AppError(409, 'UPLOAD_NOT_PENDING', 'This upload is no longer pending')
  let actual
  try {
    actual = await inspectObject(asset)
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404 || error?.name === 'NoSuchKey' || error?.name === 'NotFound') {
      throw new AppError(400, 'UPLOAD_NOT_FOUND', 'The uploaded object could not be found')
    }
    throw new AppError(502, 'STORAGE_VERIFICATION_FAILED', 'Object storage could not verify the uploaded file')
  }
  try {
    if (actual.size !== Number(asset.sizeBytes) || actual.mimeType !== asset.mimeType) {
      throw new AppError(400, 'UPLOAD_METADATA_MISMATCH', 'The uploaded file does not match the declared metadata')
    }
    verifyFileSignature(asset.kind, asset.mimeType, actual.prefix)
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { status: 'REJECTED', reviewNote: error.code } })
    throw error
  }
  const verified = await prisma.mediaAsset.update({
    where: { id: asset.id },
    data: { verifiedAt: new Date() },
    select: { id: true, kind: true, status: true, fileName: true, mimeType: true, sizeBytes: true, verifiedAt: true },
  })
  return res.json({ data: verified, message: 'File signature verified; administrator review is required before publication' })
})

router.post('/assets/:assetId/review', validate({
  params: z.object({ assetId: uuid }),
  body: z.object({ approved: z.boolean(), note: z.string().trim().max(1000).optional() }),
}), async (req, res) => {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: req.validated.params.assetId } })
  if (!asset || asset.status !== 'PENDING' || !asset.verifiedAt) throw new AppError(409, 'ASSET_NOT_REVIEWABLE', 'Only a completed and verified upload can be reviewed')
  if (asset.kind === 'BOOK_CONTENT' && req.validated.body.approved && !req.validated.body.note?.trim()) {
    throw new AppError(400, 'REVIEW_NOTE_REQUIRED', 'Record the result of the content and safety review before approving a book file')
  }
  const updated = await prisma.mediaAsset.update({
    where: { id: asset.id },
    data: {
      status: req.validated.body.approved ? 'READY' : 'REJECTED',
      reviewedById: req.auth.id,
      reviewedAt: new Date(),
      reviewNote: req.validated.body.note || null,
    },
    select: { id: true, kind: true, status: true, reviewedAt: true, reviewNote: true },
  })
  return res.json({ data: updated })
})

router.delete('/assets/:assetId', validate({ params: z.object({ assetId: uuid }) }), async (req, res) => {
  const asset = await prisma.mediaAsset.findUnique({
    where: { id: req.validated.params.assetId },
    include: { bookCover: { select: { id: true } }, bookContent: { select: { id: true } }, audioFile: { select: { id: true } } },
  })
  if (!asset) return res.status(204).end()
  if (asset.bookCover || asset.bookContent || asset.audioFile) throw new AppError(409, 'ASSET_IN_USE', 'Detach the asset from its book or audio file before removing it')
  await removeObject(asset.objectKey)
  await prisma.mediaAsset.delete({ where: { id: asset.id } })
  return res.status(204).end()
})

router.get('/assets', validate({
  query: paginationQuery.extend({ status: z.enum(['PENDING', 'READY', 'REJECTED']).optional(), kind: z.enum(['COVER', 'BOOK_CONTENT', 'AUDIO']).optional() }),
}), async (req, res) => {
  const query = req.validated.query
  const where = { ...(query.status ? { status: query.status } : {}), ...(query.kind ? { kind: query.kind } : {}) }
  const [items, total] = await Promise.all([
    prisma.mediaAsset.findMany({ where, ...paginationArgs(query), orderBy: { createdAt: 'desc' }, select: { id: true, ownerId: true, objectKey: true, kind: true, mimeType: true, fileName: true, sizeBytes: true, status: true, verifiedAt: true, reviewedAt: true, reviewNote: true, createdAt: true } }),
    prisma.mediaAsset.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.get('/authors', validate({ query: paginationQuery.extend({ search: z.string().trim().max(120).optional() }) }), async (req, res) => {
  const query = req.validated.query
  const where = query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}
  const [items, total] = await Promise.all([
    prisma.author.findMany({ where, ...paginationArgs(query), orderBy: { name: 'asc' } }),
    prisma.author.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.get('/categories', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const [items, total] = await Promise.all([
    prisma.category.findMany({ ...paginationArgs(query), orderBy: { name: 'asc' } }),
    prisma.category.count(),
  ])
  return res.json(pageResult(items, total, query))
})

router.post('/authors', validate({
  body: z.object({ name: z.string().trim().min(1).max(160), slug: slugSchema.max(180), bio: z.string().max(20000).optional().nullable(), imageUrl: z.string().url().max(2048).optional().nullable(), language: language.optional().nullable() }),
}), async (req, res) => {
  const author = await prisma.author.create({ data: req.validated.body })
  return res.status(201).json({ data: author })
})

router.patch('/authors/:id', validate({
  params: z.object({ id: uuid }),
  body: z.object({ name: z.string().trim().min(1).max(160).optional(), slug: slugSchema.max(180).optional(), bio: z.string().max(20000).nullable().optional(), imageUrl: z.string().url().max(2048).nullable().optional(), language: language.nullable().optional() }).refine((value) => Object.keys(value).length > 0),
}), async (req, res) => {
  return res.json({ data: await prisma.author.update({ where: { id: req.validated.params.id }, data: req.validated.body }) })
})

router.delete('/authors/:id', validate({ params: z.object({ id: uuid }) }), async (req, res) => {
  const author = await prisma.author.findUnique({ where: { id: req.validated.params.id }, include: { books: { select: { bookId: true } } } })
  if (!author) throw new AppError(404, 'AUTHOR_NOT_FOUND', 'Author not found')
  if (author.books.length) throw new AppError(409, 'AUTHOR_IN_USE', 'Remove this author from books before deleting')
  await prisma.author.delete({ where: { id: author.id } })
  return res.status(204).end()
})

router.post('/categories', validate({
  body: z.object({ name: z.string().trim().min(1).max(100), slug: slugSchema.max(120) }),
}), async (req, res) => {
  return res.status(201).json({ data: await prisma.category.create({ data: req.validated.body }) })
})

router.patch('/categories/:id', validate({
  params: z.object({ id: uuid }),
  body: z.object({ name: z.string().trim().min(1).max(100).optional(), slug: slugSchema.max(120).optional() }).refine((value) => Object.keys(value).length > 0),
}), async (req, res) => {
  return res.json({ data: await prisma.category.update({ where: { id: req.validated.params.id }, data: req.validated.body }) })
})

router.delete('/categories/:id', validate({ params: z.object({ id: uuid }) }), async (req, res) => {
  const category = await prisma.category.findUnique({ where: { id: req.validated.params.id }, include: { books: { select: { bookId: true } } } })
  if (!category) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found')
  if (category.books.length) throw new AppError(409, 'CATEGORY_IN_USE', 'Remove this category from books before deleting')
  await prisma.category.delete({ where: { id: category.id } })
  return res.status(204).end()
})

router.post('/books/:bookId/chapters', validate({
  params: z.object({ bookId: uuid }),
  body: z.object({ title: z.string().trim().min(1).max(300), position: z.number().int().min(0), text: z.string().max(2_000_000) }),
}), async (req, res) => {
  const { bookId } = req.validated.params
  const { title, position, text } = req.validated.body
  const book = await prisma.book.findUnique({ where: { id: bookId }, select: { id: true } })
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  const checksum = crypto.createHash('sha256').update(text, 'utf8').digest('hex')
  const record = await prisma.$transaction(async (tx) => {
    const content = await tx.bookContent.create({ data: { bookId, text, checksum } })
    return tx.chapter.create({ data: { bookId, title, position, contentId: content.id }, include: { content: { select: { id: true, checksum: true, version: true } } } })
  })
  return res.status(201).json({ data: record })
})

router.patch('/chapters/:id', validate({
  params: z.object({ id: uuid }),
  body: z.object({ title: z.string().trim().min(1).max(300).optional(), position: z.number().int().min(0).optional(), text: z.string().max(2_000_000).optional() }).refine((value) => Object.keys(value).length > 0),
}), async (req, res) => {
  const { id } = req.validated.params
  const { text, ...chapterData } = req.validated.body
  const current = await prisma.chapter.findUnique({ where: { id }, include: { content: true } })
  if (!current) throw new AppError(404, 'CHAPTER_NOT_FOUND', 'Chapter not found')
  const updated = await prisma.$transaction(async (tx) => {
    await tx.chapter.update({ where: { id }, data: chapterData })
    if (text !== undefined) {
      const checksum = crypto.createHash('sha256').update(text, 'utf8').digest('hex')
      if (current.content) {
        await tx.bookContent.update({ where: { id: current.content.id }, data: { text, checksum, version: { increment: 1 } } })
      } else {
        const content = await tx.bookContent.create({ data: { bookId: current.bookId, text, checksum } })
        await tx.chapter.update({ where: { id }, data: { contentId: content.id } })
      }
    }
    return tx.chapter.findUnique({ where: { id }, include: { content: { select: { id: true, checksum: true, version: true } } } })
  })
  return res.json({ data: updated })
})

router.delete('/chapters/:id', validate({ params: z.object({ id: uuid }) }), async (req, res) => {
  await prisma.chapter.delete({ where: { id: req.validated.params.id } })
  return res.status(204).end()
})

router.get('/vocabulary', validate({
  query: paginationQuery.extend({ search: z.string().trim().max(120).optional(), language: language.optional() }),
}), async (req, res) => {
  const query = req.validated.query
  const where = {
    ...(query.language ? { language: query.language } : {}),
    ...(query.search ? { word: { contains: query.search, mode: 'insensitive' } } : {}),
  }
  const [items, total] = await Promise.all([
    prisma.vocabularyWord.findMany({ where, ...paginationArgs(query), orderBy: [{ language: 'asc' }, { word: 'asc' }], include: { localizations: true } }),
    prisma.vocabularyWord.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.post('/vocabulary', validate({
  body: z.object({
    word: z.string().trim().min(1).max(180),
    language,
    partOfSpeech: z.string().trim().max(40).optional().nullable(),
    difficulty: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED']).optional().nullable(),
    localizations: z.array(z.object({
      interfaceLanguage: language,
      translation: z.string().max(500).optional().nullable(),
      definition: z.string().max(4000).optional().nullable(),
      example: z.string().max(4000).optional().nullable(),
      pronunciation: z.string().max(500).optional().nullable(),
    })).max(3).default([]),
  }),
}), async (req, res) => {
  const { localizations, ...input } = req.validated.body
  const word = await prisma.vocabularyWord.create({
    data: { ...input, localizations: { create: localizations } },
    include: { localizations: true },
  })
  return res.status(201).json({ data: word })
})

router.patch('/vocabulary/:id', validate({
  params: z.object({ id: uuid }),
  body: z.object({
    word: z.string().trim().min(1).max(180).optional(),
    language: language.optional(),
    partOfSpeech: z.string().trim().max(40).nullable().optional(),
    difficulty: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED']).nullable().optional(),
  }).refine((value) => Object.keys(value).length > 0),
}), async (req, res) => {
  return res.json({ data: await prisma.vocabularyWord.update({ where: { id: req.validated.params.id }, data: req.validated.body }) })
})

router.put('/vocabulary/:id/localizations/:interfaceLanguage', validate({
  params: z.object({ id: uuid, interfaceLanguage: language }),
  body: z.object({
    translation: z.string().max(500).nullable().optional(),
    definition: z.string().max(4000).nullable().optional(),
    example: z.string().max(4000).nullable().optional(),
    pronunciation: z.string().max(500).nullable().optional(),
  }).refine((value) => Object.keys(value).length > 0),
}), async (req, res) => {
  const { id, interfaceLanguage } = req.validated.params
  const localization = await prisma.vocabularyLocalization.upsert({
    where: { vocabularyId_interfaceLanguage: { vocabularyId: id, interfaceLanguage } },
    create: { vocabularyId: id, interfaceLanguage, ...req.validated.body },
    update: req.validated.body,
  })
  return res.json({ data: localization })
})

router.post('/vocabulary/mappings', validate({
  body: z.object({
    bookId: uuid, chapterId: uuid, vocabularyId: uuid,
    startOffset: z.number().int().min(0), endOffset: z.number().int().positive(),
    originalText: z.string().min(1).max(180),
  }).refine((value) => value.endOffset > value.startOffset, 'endOffset must be after startOffset'),
}), async (req, res) => {
  const input = req.validated.body
  const [chapter, word] = await Promise.all([
    prisma.chapter.findFirst({ where: { id: input.chapterId, bookId: input.bookId }, include: { content: true, book: true } }),
    prisma.vocabularyWord.findUnique({ where: { id: input.vocabularyId } }),
  ])
  if (!chapter?.content) throw new AppError(404, 'CHAPTER_CONTENT_NOT_FOUND', 'The chapter does not have text content')
  if (!word) throw new AppError(404, 'VOCABULARY_WORD_NOT_FOUND', 'Vocabulary word not found')
  if (chapter.book.language !== word.language) throw new AppError(400, 'LANGUAGE_MISMATCH', 'The word language must match the book language')
  if (!exactTextOccurrence(chapter.content.text, input.startOffset, input.endOffset, input.originalText)) {
    throw new AppError(400, 'TEXT_OFFSET_MISMATCH', 'Offsets must identify exactly the supplied original text in the current chapter version')
  }
  const mapping = await prisma.bookVocabulary.create({
    data: { ...input, contentVersion: chapter.content.version },
  })
  return res.status(201).json({ data: mapping })
})

router.delete('/vocabulary/mappings/:id', validate({ params: z.object({ id: uuid }) }), async (req, res) => {
  await prisma.bookVocabulary.delete({ where: { id: req.validated.params.id } })
  return res.status(204).end()
})

router.get('/users', validate({
  query: paginationQuery.extend({ search: z.string().trim().max(120).optional(), active: z.enum(['true', 'false']).optional() }),
}), async (req, res) => {
  const query = req.validated.query
  const where = {
    ...(query.active !== undefined ? { isActive: query.active === 'true' } : {}),
    ...(query.search ? { OR: [{ email: { contains: query.search, mode: 'insensitive' } }, { name: { contains: query.search, mode: 'insensitive' } }] } : {}),
  }
  const [items, total] = await Promise.all([
    prisma.user.findMany({ where, ...paginationArgs(query), orderBy: { createdAt: 'desc' }, select: { id: true, email: true, name: true, isActive: true, emailVerifiedAt: true, createdAt: true, role: { select: { code: true } } } }),
    prisma.user.count({ where }),
  ])
  return res.json(pageResult(items.map((user) => ({ ...user, role: user.role.code, emailVerified: Boolean(user.emailVerifiedAt), emailVerifiedAt: undefined })), total, query))
})

// Adds an administrator by email. Only a super administrator may do this. The new admin picks their
// own password through an emailed link (sent to THEIR address, never redirected) and then signs in
// with the email code like every administrator.
router.post('/users', requireRole('SUPERADMIN'), validate({
  body: z.object({
    email: z.string().trim().email().max(320).transform((value) => value.toLowerCase()),
    name: z.string().trim().min(1).max(120),
    role: z.enum(['ADMIN', 'SUPERADMIN']).default('ADMIN'),
  }),
}), async (req, res) => {
  const { getConfig } = require('../config')
  const bcrypt = require('bcryptjs')
  const { sendMail } = require('../lib/mailer')
  const config = getConfig()
  if (!config.isEmailConfigured) throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Email delivery is required to add an administrator')
  const { email, name, role: roleCode } = req.validated.body
  const [role, freePlan] = await Promise.all([
    prisma.role.findUnique({ where: { code: roleCode } }),
    prisma.membershipPlan.findUnique({ where: { code: 'FREE' } }),
  ])
  if (!role) throw new AppError(503, 'SERVICE_NOT_INITIALIZED', 'Required role has not been seeded')
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } })
  let userId
  if (existing) {
    userId = (await prisma.user.update({ where: { email }, data: { roleId: role.id, isActive: true, emailVerifiedAt: new Date() }, select: { id: true } })).id
  } else {
    const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 12)
    const created = await prisma.user.create({ data: { email, name, passwordHash, roleId: role.id, emailVerifiedAt: new Date() }, select: { id: true } })
    userId = created.id
    if (freePlan) await prisma.subscription.create({ data: { userId, planId: freePlan.id, status: 'ACTIVE' } })
  }
  const rawToken = crypto.randomBytes(32).toString('base64url')
  await prisma.passwordResetToken.create({
    data: { userId, tokenHash: crypto.createHash('sha256').update(rawToken).digest('hex'), expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
  })
  const link = new URL('/reset-password', config.FRONTEND_URL)
  link.searchParams.set('token', rawToken)
  try {
    await sendMail({
      to: email,
      redirect: false,
      subject: 'Kitobxona: siz admin etib qo‘shildingiz',
      text: `Sizni Kitobxona admin paneliga qo‘shishdi. Parol o‘rnating (havola 24 soat amal qiladi): ${link.toString()}\nKirishda emailingizga kod yuboriladi.`,
      html: `<p>Sizni Kitobxona admin paneliga qo‘shishdi.</p><p><a href="${link.toString()}">Parol o‘rnatish</a> (havola 24 soat amal qiladi). Kirishda emailingizga tasdiqlash kodi yuboriladi.</p>`,
    })
  } catch {
    throw new AppError(502, 'EMAIL_DELIVERY_FAILED', 'The administrator was added, but the invitation email could not be sent')
  }
  return res.status(201).json({ data: { id: userId, email, role: roleCode, invited: true } })
})

router.patch('/users/:id', validate({
  params: z.object({ id: uuid }),
  body: z.object({ isActive: z.boolean().optional(), role: z.enum(['USER', 'ADMIN', 'SUPERADMIN']).optional() }).refine((value) => Object.keys(value).length > 0),
}), async (req, res) => {
  const { id } = req.validated.params
  if (id === req.auth.id && req.validated.body.isActive === false) throw new AppError(400, 'SELF_DEACTIVATION_NOT_ALLOWED', 'Administrators cannot disable their own account')
  const target = await prisma.user.findUnique({ where: { id }, select: { role: { select: { code: true } } } })
  if (!target) throw new AppError(404, 'NOT_FOUND', 'User not found')
  const actorIsSuper = req.auth.role === 'SUPERADMIN'
  const touchesAdminRole = ['ADMIN', 'SUPERADMIN'].includes(req.validated.body.role) || (req.validated.body.role && target.role.code !== 'USER')
  if (!actorIsSuper && (target.role.code === 'SUPERADMIN' || touchesAdminRole)) {
    throw new AppError(403, 'FORBIDDEN', 'Only a super administrator can change administrator roles')
  }
  if (id === req.auth.id && req.validated.body.role && req.validated.body.role !== req.auth.role) {
    throw new AppError(400, 'SELF_ROLE_CHANGE_NOT_ALLOWED', 'You cannot change your own role')
  }
  const data = {}
  if (req.validated.body.isActive !== undefined) data.isActive = req.validated.body.isActive
  if (req.validated.body.role) {
    const role = await prisma.role.findUnique({ where: { code: req.validated.body.role }, select: { id: true } })
    if (!role) throw new AppError(503, 'SERVICE_NOT_INITIALIZED', 'Required role has not been seeded')
    data.roleId = role.id
  }
  const user = await prisma.user.update({
    where: { id },
    data,
    select: { id: true, email: true, name: true, isActive: true, role: { select: { code: true } } },
  })
  if (!user.isActive || !['ADMIN', 'SUPERADMIN'].includes(user.role.code)) {
    await prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } })
  }
  return res.json({ data: { ...user, role: user.role.code } })
})

router.get('/subscriptions', validate({
  query: paginationQuery.extend({ status: z.enum(['ACTIVE', 'PAST_DUE', 'CANCELED', 'EXPIRED', 'PENDING']).optional() }),
}), async (req, res) => {
  const query = req.validated.query
  const where = query.status ? { status: query.status } : {}
  const [items, total] = await Promise.all([
    prisma.subscription.findMany({ where, ...paginationArgs(query), orderBy: { createdAt: 'desc' }, include: { user: { select: { id: true, email: true, name: true } }, plan: { select: { code: true, name: true } } } }),
    prisma.subscription.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.post('/subscriptions', validate({
  body: z.object({ userId: uuid, planCode: z.enum(['FREE', 'PREMIUM']), expiresAt: z.coerce.date().nullable().optional() }),
}), async (req, res) => {
  const { userId, planCode, expiresAt } = req.validated.body
  const plan = await prisma.membershipPlan.findUnique({ where: { code: planCode } })
  if (!plan || !plan.isActive) throw new AppError(404, 'PLAN_NOT_FOUND', 'Membership plan not found or inactive')
  const subscription = await prisma.subscription.create({
    data: { userId, planId: plan.id, status: 'ACTIVE', expiresAt: expiresAt ?? null },
    include: { plan: { select: { code: true, name: true } } },
  })
  return res.status(201).json({ data: subscription, message: 'Subscription was assigned by an administrator; no payment was processed' })
})

router.patch('/subscriptions/:id', validate({
  params: z.object({ id: uuid }),
  body: z.object({ status: z.enum(['ACTIVE', 'PAST_DUE', 'CANCELED', 'EXPIRED', 'PENDING']), expiresAt: z.coerce.date().nullable().optional() }),
}), async (req, res) => {
  return res.json({ data: await prisma.subscription.update({
    where: { id: req.validated.params.id },
    data: { ...req.validated.body, ...(req.validated.body.status === 'CANCELED' ? { canceledAt: new Date() } : {}) },
    include: { plan: { select: { code: true, name: true } }, user: { select: { id: true, email: true, name: true } } },
  }) })
})

router.get('/audio', validate({ query: paginationQuery }), async (req, res) => {
  const query = req.validated.query
  const [items, total] = await Promise.all([
    prisma.audioFile.findMany({ ...paginationArgs(query), orderBy: { createdAt: 'desc' }, include: { book: { select: { id: true, title: true, status: true } }, asset: { select: { id: true, fileName: true, status: true, mimeType: true, sizeBytes: true } }, chapters: { orderBy: { position: 'asc' } } } }),
    prisma.audioFile.count(),
  ])
  return res.json(pageResult(items, total, query))
})

router.post('/audio', validate({
  body: z.object({ bookId: uuid, assetId: uuid, language }),
}), async (req, res) => {
  const { bookId, assetId, language: audioLanguage } = req.validated.body
  const [book, asset] = await Promise.all([
    prisma.book.findUnique({ where: { id: bookId }, select: { id: true } }),
    prisma.mediaAsset.findUnique({ where: { id: assetId } }),
  ])
  if (!book) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found')
  if (!asset || asset.kind !== 'AUDIO' || asset.status !== 'READY') throw new AppError(400, 'INVALID_AUDIO_ASSET', 'A reviewed audio asset is required')
  let metadata
  try {
    metadata = await getAudioMetadata(asset)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(422, 'AUDIO_METADATA_UNAVAILABLE', 'Audio metadata could not be read; verify that the uploaded media is a valid audio file')
  }
  const audioFile = await prisma.audioFile.create({
    data: { bookId, assetId, language: audioLanguage, ...metadata },
    include: { chapters: true, asset: { select: { status: true } } },
  })
  return res.status(201).json({ data: audioFile })
})

router.patch('/audio/:audioFileId', validate({
  params: z.object({ audioFileId: uuid }),
  body: z.object({ language }).strict(),
}), async (req, res) => {
  const audioFile = await prisma.audioFile.update({
    where: { id: req.validated.params.audioFileId },
    data: req.validated.body,
    include: { chapters: { orderBy: { position: 'asc' } } },
  })
  return res.json({ data: audioFile })
})

router.post('/audio/:audioFileId/chapters', validate({
  params: z.object({ audioFileId: uuid }),
  body: z.object({ title: z.string().trim().min(1).max(300), position: z.number().int().min(0), startSec: z.number().int().min(0), endSec: z.number().int().positive() }).refine((value) => value.endSec > value.startSec, 'endSec must be after startSec'),
}), async (req, res) => {
  const audio = await prisma.audioFile.findUnique({ where: { id: req.validated.params.audioFileId }, select: { id: true, durationSec: true } })
  if (!audio) throw new AppError(404, 'AUDIO_NOT_FOUND', 'Audio file not found')
  const { title, position, startSec, endSec } = req.validated.body
  if (audio.durationSec && endSec > audio.durationSec) throw new AppError(400, 'INVALID_AUDIO_RANGE', 'The chapter range exceeds the audio duration')
  const overlap = await prisma.audioChapter.findFirst({
    where: { audioFileId: audio.id, startSec: { lt: endSec }, endSec: { gt: startSec } },
    select: { id: true },
  })
  if (overlap) throw new AppError(409, 'AUDIO_CHAPTER_OVERLAP', 'Audio chapter ranges must not overlap')
  return res.status(201).json({ data: await prisma.audioChapter.create({ data: { audioFileId: audio.id, title, position, startSec, endSec } }) })
})

router.patch('/audio/:audioFileId/chapters/:chapterId', validate({
  params: z.object({ audioFileId: uuid, chapterId: uuid }),
  body: z.object({ title: z.string().trim().min(1).max(300).optional(), position: z.number().int().min(0).optional(), startSec: z.number().int().min(0).optional(), endSec: z.number().int().positive().optional() }).refine((value) => Object.keys(value).length > 0),
}), async (req, res) => {
  const { audioFileId, chapterId } = req.validated.params
  const chapter = await prisma.audioChapter.findFirst({ where: { id: chapterId, audioFileId }, include: { audioFile: { select: { durationSec: true } } } })
  if (!chapter) throw new AppError(404, 'AUDIO_CHAPTER_NOT_FOUND', 'Audio chapter not found')
  const startSec = req.validated.body.startSec ?? chapter.startSec
  const endSec = req.validated.body.endSec ?? chapter.endSec
  if (endSec <= startSec || (chapter.audioFile.durationSec && endSec > chapter.audioFile.durationSec)) {
    throw new AppError(400, 'INVALID_AUDIO_RANGE', 'Audio chapter timing is invalid')
  }
  const overlap = await prisma.audioChapter.findFirst({
    where: { audioFileId, id: { not: chapterId }, startSec: { lt: endSec }, endSec: { gt: startSec } },
    select: { id: true },
  })
  if (overlap) throw new AppError(409, 'AUDIO_CHAPTER_OVERLAP', 'Audio chapter ranges must not overlap')
  return res.json({ data: await prisma.audioChapter.update({ where: { id: chapterId }, data: { ...req.validated.body, startSec, endSec } }) })
})

router.delete('/audio/:audioFileId/chapters/:chapterId', validate({
  params: z.object({ audioFileId: uuid, chapterId: uuid }),
}), async (req, res) => {
  await prisma.audioChapter.deleteMany({ where: { id: req.validated.params.chapterId, audioFileId: req.validated.params.audioFileId } })
  return res.status(204).end()
})

router.delete('/audio/:audioFileId', validate({
  params: z.object({ audioFileId: uuid }),
}), async (req, res) => {
  const result = await prisma.audioFile.deleteMany({ where: { id: req.validated.params.audioFileId } })
  if (!result.count) return res.status(204).end()
  return res.status(204).end()
})

router.post('/audio/:audioFileId/sync', validate({
  params: z.object({ audioFileId: uuid }),
  body: z.object({
    chapterId: uuid, sentenceId: z.string().trim().min(1).max(160),
    textStartOffset: z.number().int().min(0), textEndOffset: z.number().int().positive(),
    audioStartMs: z.number().int().min(0), audioEndMs: z.number().int().positive(),
  }).refine((value) => value.textEndOffset > value.textStartOffset && value.audioEndMs > value.audioStartMs, 'End offsets must be greater than start offsets'),
}), async (req, res) => {
  const { audioFileId } = req.validated.params
  const input = req.validated.body
  const audio = await prisma.audioFile.findUnique({ where: { id: audioFileId }, select: { id: true, bookId: true, durationSec: true } })
  if (!audio) throw new AppError(404, 'AUDIO_NOT_FOUND', 'Audio file not found')
  const [chapter, audioChapter] = await Promise.all([
    prisma.chapter.findFirst({ where: { id: input.chapterId, bookId: audio.bookId }, include: { content: true } }),
    prisma.audioChapter.findFirst({ where: { audioFileId, startSec: { lte: Math.floor(input.audioStartMs / 1000) }, endSec: { gte: Math.ceil(input.audioEndMs / 1000) } } }),
  ])
  if (!chapter?.content) throw new AppError(404, 'CHAPTER_CONTENT_NOT_FOUND', 'The text chapter does not have content')
  if (!audioChapter) throw new AppError(400, 'INVALID_AUDIO_RANGE', 'The sentence timing must fit within an audio chapter')
  if (chapter.content.text.slice(input.textStartOffset, input.textEndOffset).length !== input.textEndOffset - input.textStartOffset) {
    throw new AppError(400, 'INVALID_TEXT_RANGE', 'The text range exceeds chapter content')
  }
  return res.status(201).json({ data: await prisma.audioTextSync.create({
    data: { ...input, bookId: audio.bookId, audioChapterId: audioChapter.id },
  }) })
})

router.get('/reviews', validate({ query: paginationQuery.extend({ visible: z.enum(['true', 'false']).optional() }) }), async (req, res) => {
  const query = req.validated.query
  const where = query.visible === undefined ? {} : { isVisible: query.visible === 'true' }
  const [items, total] = await Promise.all([
    prisma.review.findMany({ where, ...paginationArgs(query), orderBy: { createdAt: 'desc' }, include: { book: { select: { id: true, title: true } }, user: { select: { id: true, name: true } } } }),
    prisma.review.count({ where }),
  ])
  return res.json(pageResult(items, total, query))
})

router.patch('/reviews/:id', validate({
  params: z.object({ id: uuid }),
  body: z.object({ isVisible: z.boolean() }),
}), async (req, res) => {
  const result = await prisma.review.updateMany({ where: { id: req.validated.params.id }, data: req.validated.body })
  if (!result.count) throw new AppError(404, 'REVIEW_NOT_FOUND', 'Review not found')
  return res.json({ data: await prisma.review.findUnique({ where: { id: req.validated.params.id } }) })
})

module.exports = router
