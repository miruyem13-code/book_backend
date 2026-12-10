const { Router } = require('express')
const { z } = require('zod')
const { prisma } = require('../db')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')
const { canAccessBook } = require('../lib/entitlements')
const { paginationArgs, paginationQuery, pageResult } = require('../lib/pagination')

const router = Router()
const language = z.enum(['uz', 'en', 'ru'])

router.get('/chapters/:chapterId', authenticate, validate({
  params: z.object({ chapterId: z.string().uuid() }),
  query: z.object({ interfaceLanguage: language }),
}), async (req, res) => {
  const chapter = await prisma.chapter.findUnique({
    where: { id: req.validated.params.chapterId },
    include: { book: true, content: { select: { version: true } } },
  })
  if (!chapter || chapter.book.status !== 'PUBLISHED') throw new AppError(404, 'CHAPTER_NOT_FOUND', 'Chapter not found')
  if (!(await canAccessBook(req.auth.id, chapter.book))) throw new AppError(403, 'PREMIUM_REQUIRED', 'An active premium subscription is required')
  const mappings = await prisma.bookVocabulary.findMany({
    where: {
      bookId: chapter.bookId,
      chapterId: chapter.id,
      contentVersion: chapter.content?.version ?? 1,
      vocabulary: { language: chapter.book.language },
    },
    orderBy: [{ startOffset: 'asc' }, { endOffset: 'asc' }],
    include: {
      vocabulary: {
        include: { localizations: { where: { interfaceLanguage: req.validated.query.interfaceLanguage } } },
      },
    },
  })
  return res.json({
    data: {
      bookId: chapter.bookId,
      chapterId: chapter.id,
      contentVersion: chapter.content?.version ?? 1,
      occurrences: mappings.map((mapping) => {
        const localized = mapping.vocabulary.localizations[0]
        return {
          occurrenceId: mapping.id,
          wordId: mapping.vocabulary.id,
          word: mapping.vocabulary.word,
          language: mapping.vocabulary.language,
          startOffset: mapping.startOffset,
          endOffset: mapping.endOffset,
          originalText: mapping.originalText,
          translation: localized?.translation ?? null,
          definition: localized?.definition ?? null,
          example: localized?.example ?? null,
          pronunciation: localized?.pronunciation ?? null,
          partOfSpeech: mapping.vocabulary.partOfSpeech,
          difficulty: mapping.vocabulary.difficulty,
        }
      }),
    },
  })
})

router.get('/words/:id', authenticate, validate({
  params: z.object({ id: z.string().uuid() }),
  query: z.object({ interfaceLanguage: language }),
}), async (req, res) => {
  const word = await prisma.vocabularyWord.findUnique({
    where: { id: req.validated.params.id },
    include: { localizations: { where: { interfaceLanguage: req.validated.query.interfaceLanguage } } },
  })
  if (!word) throw new AppError(404, 'VOCABULARY_WORD_NOT_FOUND', 'Vocabulary word not found')
  const localized = word.localizations[0]
  return res.json({
    data: {
      id: word.id, word: word.word, language: word.language,
      translation: localized?.translation ?? null,
      definition: localized?.definition ?? null,
      example: localized?.example ?? null,
      pronunciation: localized?.pronunciation ?? null,
      partOfSpeech: word.partOfSpeech, difficulty: word.difficulty,
    },
  })
})

router.get('/me', authenticate, validate({
  query: paginationQuery.extend({ search: z.string().trim().max(120).optional(), language: language.optional() }),
}), async (req, res) => {
  const query = req.validated.query
  const where = {
    userId: req.auth.id,
    vocabulary: {
      ...(query.language ? { language: query.language } : {}),
      ...(query.search ? { word: { contains: query.search, mode: 'insensitive' } } : {}),
    },
  }
  const [items, total] = await Promise.all([
    prisma.userVocabulary.findMany({
      where, ...paginationArgs(query), orderBy: { createdAt: 'desc' },
      include: { vocabulary: { include: { localizations: { where: { interfaceLanguage: req.auth.preferredLanguage } } } } },
    }),
    prisma.userVocabulary.count({ where }),
  ])
  return res.json(pageResult(items.map(({ vocabulary, createdAt }) => {
    const localized = vocabulary.localizations[0]
    return {
      id: vocabulary.id, word: vocabulary.word, language: vocabulary.language, savedAt: createdAt,
      translation: localized?.translation ?? null, definition: localized?.definition ?? null,
      example: localized?.example ?? null, pronunciation: localized?.pronunciation ?? null,
      partOfSpeech: vocabulary.partOfSpeech, difficulty: vocabulary.difficulty,
    }
  }), total, query))
})

router.post('/me', authenticate, validate({
  body: z.object({ vocabularyId: z.string().uuid() }),
}), async (req, res) => {
  const vocabularyId = req.validated.body.vocabularyId
  const word = await prisma.vocabularyWord.findUnique({ where: { id: vocabularyId }, select: { id: true } })
  if (!word) throw new AppError(404, 'VOCABULARY_WORD_NOT_FOUND', 'Vocabulary word not found')
  const saved = await prisma.userVocabulary.upsert({
    where: { userId_vocabularyId: { userId: req.auth.id, vocabularyId } },
    create: { userId: req.auth.id, vocabularyId },
    update: {},
  })
  return res.status(201).json({ data: saved })
})

router.delete('/me/:vocabularyId', authenticate, validate({
  params: z.object({ vocabularyId: z.string().uuid() }),
}), async (req, res) => {
  await prisma.userVocabulary.deleteMany({
    where: { userId: req.auth.id, vocabularyId: req.validated.params.vocabularyId },
  })
  return res.status(204).end()
})

module.exports = router
