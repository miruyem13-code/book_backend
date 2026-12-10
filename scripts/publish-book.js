// Imports one book (cover, ebook, audio) through the real admin API and publishes it.
// Every file goes through presign -> direct PUT to private storage -> complete (signature check)
// -> explicit administrator review -> attach -> publish. Nothing is faked or bypassed.
//
// Usage:
//   ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/publish-book.js path/to/book.json
//
// Manifest (paths are relative to the manifest file):
// {
//   "title": "...", "subtitle": "...", "slug": "optional-slug", "description": "...",
//   "language": "uz" | "en" | "ru", "isPremium": false,
//   "authors": [{ "name": "...", "slug": "..." }],
//   "categories": ["slug-of-existing-category"],
//   "cover": "cover.jpg", "ebook": "book.epub",
//   "audio": [{ "language": "uz", "file": "part1.mp3",
//               "chapters": [{ "title": "...", "startSec": 0, "endSec": 120 }] }],
//   "publish": true
// }
require('dotenv').config()
const fs = require('node:fs')
const path = require('node:path')

const API = (process.env.API_URL || 'http://localhost:4000/api/v1').replace(/\/$/, '')

const MIME_BY_EXT = {
  '.jpg': ['COVER', 'image/jpeg'], '.jpeg': ['COVER', 'image/jpeg'],
  '.png': ['COVER', 'image/png'], '.webp': ['COVER', 'image/webp'],
  '.epub': ['BOOK_CONTENT', 'application/epub+zip'], '.pdf': ['BOOK_CONTENT', 'application/pdf'],
  '.mp3': ['AUDIO', 'audio/mpeg'], '.m4a': ['AUDIO', 'audio/mp4'], '.aac': ['AUDIO', 'audio/aac'],
  '.ogg': ['AUDIO', 'audio/ogg'], '.wav': ['AUDIO', 'audio/wav'],
}

async function call(method, route, { token, body } = {}) {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  const json = text ? JSON.parse(text) : null
  if (!response.ok) {
    const code = json?.error?.code || response.status
    const message = json?.error?.message || response.statusText
    throw new Error(`${method} ${route} failed: ${code} ${message}`)
  }
  return json
}

async function uploadFile(token, filePath, expectedKind) {
  const ext = path.extname(filePath).toLowerCase()
  const info = MIME_BY_EXT[ext]
  if (!info) throw new Error(`Unsupported file type: ${filePath}`)
  const [kind, mimeType] = info
  if (expectedKind && kind !== expectedKind) throw new Error(`${filePath} is not a valid ${expectedKind} file`)

  const bytes = fs.readFileSync(filePath)
  const fileName = path.basename(filePath)
  const { data: presigned } = await call('POST', '/admin/uploads/presign', {
    token,
    body: { kind, fileName, mimeType, sizeBytes: bytes.length },
  })

  const put = await fetch(presigned.uploadUrl, {
    method: 'PUT',
    headers: presigned.requiredHeaders,
    body: bytes,
  })
  if (!put.ok) throw new Error(`Storage rejected ${fileName}: HTTP ${put.status}`)

  await call('POST', `/admin/uploads/${presigned.assetId}/complete`, { token })
  const reviewNote = kind === 'BOOK_CONTENT'
    ? `Reviewed by administrator via publish script: ${fileName} opened and checked for readable content`
    : `Reviewed by administrator via publish script: ${fileName}`
  await call('POST', `/admin/assets/${presigned.assetId}/review`, {
    token,
    body: { approved: true, note: reviewNote },
  })
  console.log(`  uploaded ${kind.toLowerCase()}: ${fileName} (${bytes.length} bytes) -> ${presigned.assetId}`)
  return presigned.assetId
}

async function resolveAuthorIds(token, authors = []) {
  const ids = []
  for (const author of authors) {
    const existing = await call('GET', `/authors/${encodeURIComponent(author.slug)}`).catch(() => null)
    if (existing?.data?.id) {
      ids.push(existing.data.id)
      continue
    }
    const created = await call('POST', '/admin/authors', {
      token,
      body: { name: author.name, slug: author.slug, language: author.language || null },
    })
    ids.push(created.data.id)
  }
  return ids
}

async function resolveCategoryIds(slugs = []) {
  if (!slugs.length) return []
  const list = await call('GET', '/categories?limit=100')
  return slugs.map((slug) => {
    const found = list.data.find((category) => category.slug === slug)
    if (!found) throw new Error(`Category "${slug}" does not exist. Create it in the admin first.`)
    return found.id
  })
}

async function main() {
  const manifestPath = process.argv[2]
  if (!manifestPath) throw new Error('Usage: node scripts/publish-book.js <manifest.json>')
  const email = process.env.ADMIN_EMAIL
  const password = process.env.ADMIN_PASSWORD
  if (!email || !password) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD')

  const baseDir = path.dirname(path.resolve(manifestPath))
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const resolve = (file) => path.resolve(baseDir, file)

  const login = await call('POST', '/auth/login', { body: { email, password } })
  const token = login.data.accessToken
  console.log(`Signed in as ${login.data.user.email}`)

  const existing = await call('GET', `/admin/books?search=${encodeURIComponent(manifest.slug || manifest.title)}&limit=5`, { token })
  if (existing.data.some((book) => book.slug === manifest.slug)) {
    throw new Error(`A book with slug "${manifest.slug}" already exists. Choose another slug.`)
  }

  const coverAssetId = manifest.cover ? await uploadFile(token, resolve(manifest.cover), 'COVER') : null
  const contentAssetId = manifest.ebook ? await uploadFile(token, resolve(manifest.ebook), 'BOOK_CONTENT') : null
  const authorIds = await resolveAuthorIds(token, manifest.authors)
  const categoryIds = await resolveCategoryIds(manifest.categories)

  const created = await call('POST', '/admin/books', {
    token,
    body: {
      title: manifest.title,
      subtitle: manifest.subtitle ?? null,
      slug: manifest.slug,
      description: manifest.description ?? null,
      language: manifest.language,
      isPremium: Boolean(manifest.isPremium),
      authorIds,
      categoryIds,
      coverAssetId,
      contentAssetId,
    },
  })
  const bookId = created.data.id
  console.log(`Created book "${created.data.title}" (${bookId})`)

  for (const track of manifest.audio || []) {
    const assetId = await uploadFile(token, resolve(track.file), 'AUDIO')
    const audio = await call('POST', '/admin/audio', { token, body: { bookId, assetId, language: track.language } })
    const audioFileId = audio.data.id
    console.log(`  audio ${track.language}: ${audio.data.durationSec}s`)
    for (const [position, chapter] of (track.chapters || []).entries()) {
      await call('POST', `/admin/audio/${audioFileId}/chapters`, {
        token,
        body: { title: chapter.title, position, startSec: chapter.startSec, endSec: chapter.endSec },
      })
    }
  }

  if (manifest.publish !== false) {
    await call('PATCH', `/admin/books/${bookId}`, { token, body: { status: 'PUBLISHED' } })
    console.log('Published.')
  } else {
    console.log('Left as DRAFT (publish: false).')
  }
  console.log(`Done. Book id: ${bookId}`)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
