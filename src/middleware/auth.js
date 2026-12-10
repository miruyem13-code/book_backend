const jwt = require('jsonwebtoken')
const { getConfig } = require('../config')
const { prisma } = require('../db')
const { AppError } = require('../lib/errors')

function getBearerToken(header = '') {
  const match = /^Bearer\s+([^\s]+)$/i.exec(header)
  return match?.[1]
}

async function authenticate(req, res, next) {
  const token = getBearerToken(req.get('authorization'))
  if (!token) return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication is required'))

  try {
    const config = getConfig()
    const claims = jwt.verify(token, config.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: 'kitobxona-api',
      audience: 'kitobxona-client',
    })
    if (claims.type !== 'access' || typeof claims.sub !== 'string') {
      throw new AppError(401, 'INVALID_TOKEN', 'The access token is invalid')
    }
    const user = await prisma.user.findUnique({
      where: { id: claims.sub },
      select: { id: true, email: true, name: true, isActive: true, emailVerifiedAt: true, preferredLanguage: true, role: { select: { code: true } } },
    })
    if (!user || !user.isActive) throw new AppError(401, 'INVALID_SESSION', 'The session is no longer valid')
    req.auth = { id: user.id, email: user.email, name: user.name, role: user.role.code, emailVerified: Boolean(user.emailVerifiedAt), preferredLanguage: user.preferredLanguage }
    return next()
  } catch (error) {
    if (error instanceof AppError) return next(error)
    if (error.name === 'TokenExpiredError') return next(new AppError(401, 'TOKEN_EXPIRED', 'The access token has expired'))
    return next(new AppError(401, 'INVALID_TOKEN', 'The access token is invalid'))
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.auth) return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication is required'))
    if (!roles.includes(req.auth.role)) return next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action'))
    return next()
  }
}

const ADMIN_ROLES = ['ADMIN', 'SUPERADMIN']
const isAdminRole = (role) => ADMIN_ROLES.includes(role)

module.exports = { authenticate, requireRole, getBearerToken, ADMIN_ROLES, isAdminRole }
