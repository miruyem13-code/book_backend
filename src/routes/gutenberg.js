const { Router } = require('express')
const { z } = require('zod')
const { validate } = require('../middleware/validate')
const { AppError } = require('../lib/errors')

// Free, keyless public-domain books from Project Gutenberg: search uses its OPDS feed,
// reading uses its plain-text files. Everything is proxied so readers stay on our site.
const BASE_URL = 'https://www.gutenberg.org'
const PAGE_CHARS = 5000
const MAX_TEXT_CHARS = 6_000_000

function createCache(max) {
  const map = new Map()
  return {
    get: (key) => map.get(key),
    set(key, value) {
      if (map.size >= max) map.delete(map.keys().next().value)
      map.set(key, value)
    },
  }
}
const searches = createCache(200)
const books = createCache(10)

const router = Router()

async function download(url) {
  try {
    const response = await fetch(url, { headers: { 'User-Agent': 'Kitobxona' }, signal: AbortSignal.timeout(15000) })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`Gutenberg responded ${response.status}`)
    return await response.text()
  } catch {
    throw new AppError(502, 'GUTENBERG_UNAVAILABLE', 'Project Gutenberg is not reachable right now')
  }
}

function decodeXml(value) {
  return value
    .replace(/&#(\d+);/gu, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, '&')
}

function parseFeed(xml) {
  const items = []
  for (const [, entry] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gu)) {
    const id = entry.match(/\/ebooks\/(\d+)\.opds<\/id>/u)?.[1]
    if (!id) continue // navigation entries such as "Authors" and "Subjects"
    items.push({
      id,
      title: decodeXml(entry.match(/<title>([\s\S]*?)<\/title>/u)?.[1] || ''),
      author: decodeXml(entry.match(/<content type="text">([\s\S]*?)<\/content>/u)?.[1] || ''),
      coverUrl: `${BASE_URL}/cache/epub/${id}/pg${id}.cover.medium.jpg`,
    })
  }
  const next = xml.match(/<link rel="next"[^>]*start_index=(\d+)/u)?.[1]
  return { items, nextIndex: next ? Number(next) : null }
}

// Cuts the licence header and footer, unwraps hard line breaks and groups paragraphs into pages.
function parseBook(raw) {
  const text = raw.slice(0, MAX_TEXT_CHARS).replace(/\r/gu, '')
  const field = (name) => text.match(new RegExp(`^${name}: (.+)$`, 'mu'))?.[1].trim() || ''
  const start = text.match(/\*\*\* ?START OF [^\n]*?\*\*\*/u)
  const end = text.match(/\*\*\* ?END OF /u)
  const body = text.slice(start ? start.index + start[0].length : 0, end ? end.index : text.length)
    // Picture captions can span several lines and contain their own brackets.
    .replace(/\[Illustration(?:[^[\]]|\[[^\]]*\])*\]/gu, '')
  const pages = [[]]
  let size = 0
  for (const block of body.split(/\n\s*\n/u)) {
    // Verse and tables of contents have short lines that must stay separate; prose is re-wrapped.
    const lines = block.replace(/_/gu, '').split('\n').map((line) => line.replace(/\s+/gu, ' ').trim()).filter(Boolean)
    const keepLines = lines.length > 1 && lines.slice(0, -1).every((line) => line.length < 55)
    const paragraph = lines.join(keepLines ? '\n' : ' ')
    if (!paragraph) continue
    if (size && size + paragraph.length > PAGE_CHARS) {
      pages.push([])
      size = 0
    }
    pages[pages.length - 1].push(paragraph)
    size += paragraph.length
  }
  return { title: field('Title'), author: field('Author'), language: field('Language'), pages }
}

router.get('/', validate({
  query: z.object({
    q: z.string().trim().max(200).default(''),
    startIndex: z.coerce.number().int().min(1).max(100000).default(1),
    lang: z.string().trim().regex(/^[a-z]{2}$/u).optional(),
  }),
}), async (req, res) => {
  const { q, startIndex, lang } = req.validated.query
  const params = new URLSearchParams({ start_index: String(startIndex), sort_order: 'downloads' })
  const query = [q, lang && `l.${lang}`].filter(Boolean).join(' ')
  if (query) params.set('query', query)
  const url = `${BASE_URL}/ebooks/search.opds/?${params.toString()}`

  let result = searches.get(url)
  if (!result || result.expires < Date.now()) {
    const xml = await download(url)
    result = { ...parseFeed(xml || ''), expires: Date.now() + 10 * 60 * 1000 }
    searches.set(url, result)
  }
  return res.json({ data: result.items, meta: { nextIndex: result.nextIndex } })
})

router.get('/:id', validate({
  params: z.object({ id: z.string().regex(/^[1-9]\d{0,6}$/u) }),
  query: z.object({ page: z.coerce.number().int().min(1).default(1) }),
}), async (req, res) => {
  const { id } = req.validated.params
  let book = books.get(id)
  if (!book) {
    const raw = await download(`${BASE_URL}/cache/epub/${id}/pg${id}.txt`)
    if (raw === null) throw new AppError(404, 'BOOK_TEXT_NOT_FOUND', 'This book has no text version')
    book = parseBook(raw)
    books.set(id, book)
  }
  const page = Math.min(req.validated.query.page, book.pages.length)
  return res.json({
    data: {
      id, title: book.title, author: book.author, language: book.language,
      page, totalPages: book.pages.length, paragraphs: book.pages[page - 1],
    },
  })
})

module.exports = router
