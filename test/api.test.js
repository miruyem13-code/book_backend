process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://test:test@localhost:5432/kitobxona_test'
process.env.JWT_ACCESS_SECRET = 'test-only-access-secret-that-is-long-enough'
process.env.JWT_ACCESS_TTL = '15m'
process.env.JWT_REFRESH_DAYS = '30'
process.env.CORS_ORIGINS = 'http://localhost:5173'
process.env.FRONTEND_URL = 'http://localhost:5173'

const crypto = require('node:crypto')
const request = require('supertest')
const jwt = require('jsonwebtoken')
const { createApp } = require('../src/app')
const { prisma } = require('../src/db')
const { validateUpload, verifyFileSignature } = require('../src/lib/asset-validation')
const { exactTextOccurrence } = require('../src/lib/vocabulary-offsets')

const app = createApp()
const userId = 'c0d836bb-badd-41dd-bab1-23fbeb77a6d4'

function accessToken() {
  return jwt.sign({ type: 'access' }, process.env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: userId,
    issuer: 'kitobxona-api',
    audience: 'kitobxona-client',
    expiresIn: '5m',
  })
}

function mockUser(role = 'USER') {
  return {
    id: userId,
    email: 'member@example.test',
    name: 'Test Member',
    isActive: true,
    emailVerifiedAt: new Date(),
    preferredLanguage: 'uz',
    role: { code: role },
  }
}

afterEach(() => jest.restoreAllMocks())

describe('REST API security and contracts', () => {
  test('liveness health check does not require the database', async () => {
    const response = await request(app).get('/health/live')
    expect(response.status).toBe(200)
    expect(response.body.data.status).toBe('ok')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['x-request-id']).toBeTruthy()
  })

  test('returns a consistent error envelope for unknown routes', async () => {
    const response = await request(app).get('/api/v1/not-a-route')
    expect(response.status).toBe(404)
    expect(response.body.error.code).toBe('ROUTE_NOT_FOUND')
    expect(response.body.error.message).toBeTruthy()
    expect(response.body.stack).toBeUndefined()
  })

  test('serves a valid OpenAPI document with operations at the path level', async () => {
    const response = await request(app).get('/api/v1/openapi.json')
    expect(response.status).toBe(200)
    expect(response.body.paths['/vocabulary/me']).toHaveProperty('get')
    expect(response.body.paths['/vocabulary/me']).toHaveProperty('post')
    expect(response.body.paths['/vocabulary/me'].get).not.toHaveProperty('post')
  })

  test('rejects invalid registration data before touching persistence or email', async () => {
    const response = await request(app).post('/api/v1/auth/register').send({
      name: '',
      email: 'not-an-email',
      password: 'short',
    })
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('VALIDATION_ERROR')
    expect(response.body.error.details.length).toBeGreaterThan(0)
  })

  test('rejects missing bearer credentials on private routes', async () => {
    const response = await request(app).get('/api/v1/favorites')
    expect(response.status).toBe(401)
    expect(response.body.error.code).toBe('UNAUTHENTICATED')
  })

  test('rejects ordinary users from administrator APIs', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(mockUser('USER'))
    const response = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${accessToken()}`)
    expect(response.status).toBe(403)
    expect(response.body.error.code).toBe('FORBIDDEN')
  })

  test('permits administrator access after resolving the database role', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(mockUser('ADMIN'))
    jest.spyOn(prisma.user, 'count').mockResolvedValue(0)
    jest.spyOn(prisma.book, 'count').mockResolvedValue(0)
    jest.spyOn(prisma.mediaAsset, 'count').mockResolvedValue(0)
    jest.spyOn(prisma.subscription, 'count').mockResolvedValue(0)
    jest.spyOn(prisma.review, 'count').mockResolvedValue(0)
    const response = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${accessToken()}`)
    expect(response.status).toBe(200)
    expect(response.body.data).toMatchObject({ users: 0, books: 0, pendingAssetReviews: 0 })
  })

  test('prevents a browser origin outside the configured allowlist', async () => {
    const response = await request(app)
      .get('/health/live')
      .set('Origin', 'https://untrusted.example')
    expect(response.status).toBe(403)
    expect(response.body.error.code).toBe('ORIGIN_NOT_ALLOWED')
  })

  test('validates pagination limits', async () => {
    const response = await request(app).get('/api/v1/books?limit=101')
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('VALIDATION_ERROR')
  })
})

describe('asset validation', () => {
  test('rejects unsupported MIME types and oversized uploads', () => {
    expect(() => validateUpload('COVER', 'image/svg+xml', 100, 'cover.svg')).toThrow('not supported')
    expect(() => validateUpload('AUDIO', 'audio/mpeg', 1024 ** 3 + 1, 'audio.mp3')).toThrow('File size')
  })

  test('requires a valid signature matching the declared media type', () => {
    expect(() => verifyFileSignature('COVER', 'image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).not.toThrow()
    expect(() => verifyFileSignature('COVER', 'image/png', Buffer.from('%PDF-1.7'))).toThrow('do not match')
  })
})

describe('stable vocabulary offsets', () => {
  test('matches exact Unicode text, punctuation, and full surrogate pairs only', () => {
    const text = 'Kitob, 儿童 — 😊kitob!'
    const wordStart = text.indexOf('kitob')
    const emojiStart = text.indexOf('😊')
    expect(exactTextOccurrence(text, wordStart, wordStart + 5, 'kitob')).toBe(true)
    expect(exactTextOccurrence(text, 0, 6, 'Kitob,')).toBe(true)
    expect(exactTextOccurrence(text, emojiStart, emojiStart + 2, '😊')).toBe(true)
    expect(exactTextOccurrence(text, emojiStart + 1, emojiStart + 2, '\ude0a')).toBe(false)
    expect(exactTextOccurrence(text, wordStart, wordStart + 5, 'Kitob')).toBe(false)
  })
})

describe('PostgreSQL constraints', () => {
  const databaseSuite = process.env.TEST_DATABASE_URL ? describe : describe.skip

  databaseSuite('live database', () => {
    const testPrisma = require('../src/db').prisma
    let role
    let email

    beforeAll(async () => {
      await testPrisma.$connect()
      role = await testPrisma.role.upsert({
        where: { code: 'USER' },
        create: { code: 'USER', name: 'User' },
        update: {},
      })
      email = `constraint-${crypto.randomUUID()}@example.test`
    })

    afterAll(async () => {
      if (email) await testPrisma.user.deleteMany({ where: { email } })
      await testPrisma.$disconnect()
    })

    test('enforces user email uniqueness', async () => {
      const input = { email, name: 'Constraint Test', passwordHash: 'test-hash', roleId: role.id }
      await testPrisma.user.create({ data: input })
      await expect(testPrisma.user.create({ data: input })).rejects.toMatchObject({ code: 'P2002' })
    })

    test('enforces required role foreign keys', async () => {
      await expect(testPrisma.user.create({
        data: { email: `fk-${crypto.randomUUID()}@example.test`, name: 'FK Test', passwordHash: 'test-hash', roleId: '00000000-0000-4000-8000-000000000001' },
      })).rejects.toMatchObject({ code: 'P2003' })
    })
  })
})
