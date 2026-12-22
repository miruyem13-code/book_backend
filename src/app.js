const crypto = require('node:crypto')

// Prisma returns BigInt for sizeBytes columns. JSON has no BigInt type, so serialize them as numbers.
// Values here are file sizes capped at 1 GiB, far below Number.MAX_SAFE_INTEGER.
if (!Object.prototype.hasOwnProperty.call(BigInt.prototype, 'toJSON')) {
  BigInt.prototype.toJSON = function toJSON() {
    return Number(this)
  }
}

const express = require('express')
const compression = require('compression')
const cors = require('cors')
const helmet = require('helmet')
const morgan = require('morgan')
const { rateLimit } = require('express-rate-limit')
const { getConfig } = require('./config')
const { prisma } = require('./db')
const { AppError, handleError } = require('./lib/errors')
const authRoutes = require('./routes/auth')
const booksRoutes = require('./routes/books')
const authorsRoutes = require('./routes/authors')
const categoriesRoutes = require('./routes/categories')
const chaptersRoutes = require('./routes/chapters')
const audioRoutes = require('./routes/audio')
const vocabularyRoutes = require('./routes/vocabulary')
const bookmarksRoutes = require('./routes/bookmarks')
const highlightsRoutes = require('./routes/highlights')
const notesRoutes = require('./routes/notes')
const progressRoutes = require('./routes/progress')
const favoritesRoutes = require('./routes/favorites')
const reviewsRoutes = require('./routes/reviews')
const usersRoutes = require('./routes/users')
const plansRoutes = require('./routes/plans')
const adminRoutes = require('./routes/admin')
const gutenbergRoutes = require('./routes/gutenberg')
const swaggerUi = require('swagger-ui-express')
const openapi = require('../docs/openapi.json')

function createApp() {
  const config = getConfig()
  const app = express()

  app.disable('x-powered-by')
  // Behind Vercel's or Render's proxy the client address arrives in X-Forwarded-For.
  if (process.env.VERCEL || process.env.RENDER) app.set('trust proxy', 1)
  app.use((req, res, next) => {
    const requestId = req.get('x-request-id')
    req.id = requestId && /^[a-zA-Z0-9._-]{1,100}$/u.test(requestId) ? requestId : crypto.randomUUID()
    res.setHeader('X-Request-Id', req.id)
    next()
  })
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }))
  app.use(cors({
    credentials: true,
    origin(origin, callback) {
      if (!origin || config.corsOrigins.includes(origin)) return callback(null, true)
      return callback(new AppError(403, 'ORIGIN_NOT_ALLOWED', 'This origin is not allowed'))
    },
  }))
  app.use(compression())
  app.use(express.json({ limit: '3mb', strict: true, type: 'application/json' }))
  if (!config.isProduction) app.use(morgan('dev'))

  app.get('/health/live', (req, res) => res.status(200).json({ data: { status: 'ok', requestId: req.id } }))
  app.get('/health/ready', async (req, res) => {
    await prisma.$queryRaw`SELECT 1`
    return res.status(200).json({ data: { status: 'ready', requestId: req.id } })
  })

  const apiLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.isProduction ? 1000 : 10000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.' } },
  })
  app.use('/api/v1', apiLimit)
  app.get('/api/v1', (req, res) => res.json({ data: { name: 'Kitobxona API', version: '1.0.0', documentation: '/api/v1/openapi.json' } }))
  app.get('/api/v1/openapi.json', (req, res) => res.json(openapi))
  // Swagger UI needs inline bootstrap script/style, which helmet's default CSP blocks. Relax CSP for this path only.
  app.use('/api/v1/docs', (req, res, next) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'")
    next()
  })
  app.use('/api/v1/docs', swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'Kitobxona API docs' }))

  app.use('/api/v1/auth', authRoutes)
  app.use('/api/v1/users', usersRoutes)
  app.use('/api/v1/books', booksRoutes)
  app.use('/api/v1/authors', authorsRoutes)
  app.use('/api/v1/categories', categoriesRoutes)
  app.use('/api/v1/chapters', chaptersRoutes)
  app.use('/api/v1/audio', audioRoutes)
  app.use('/api/v1/vocabulary', vocabularyRoutes)
  app.use('/api/v1/bookmarks', bookmarksRoutes)
  app.use('/api/v1/highlights', highlightsRoutes)
  app.use('/api/v1/notes', notesRoutes)
  app.use('/api/v1/progress', progressRoutes)
  app.use('/api/v1/favorites', favoritesRoutes)
  app.use('/api/v1/reviews', reviewsRoutes)
  app.use('/api/v1/plans', plansRoutes)
  app.use('/api/v1/admin', adminRoutes)
  app.use('/api/v1/gutenberg', gutenbergRoutes)
  if (config.isLocalStorage) app.use('/api/v1/storage', require('./routes/storage-local'))

  app.use((req, res, next) => next(new AppError(404, 'ROUTE_NOT_FOUND', 'API route not found')))
  app.use(handleError)
  return app
}

module.exports = { createApp }
