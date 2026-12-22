const { Router } = require('express')
const bcrypt = require('bcryptjs')
const crypto = require('node:crypto')
const jwt = require('jsonwebtoken')
const { z } = require('zod')
const { prisma } = require('../db')
const { getConfig } = require('../config')
const { AppError } = require('../lib/errors')
const { validate } = require('../middleware/validate')
const { sendMail } = require('../lib/mailer')
const { authenticate } = require('../middleware/auth')
const { rateLimit } = require('express-rate-limit')

const router = Router()
// Production keeps the strict budget; local development gets room to log in and test repeatedly.
const isDevelopment = process.env.NODE_ENV !== 'production'
const authLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: isDevelopment ? 1000 : 12,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many authentication attempts. Try again later.' } },
})
// Refresh runs on every page load in the client, so it gets its own, looser budget.
const refreshLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many session refresh attempts. Try again later.' } },
})
const emailSchema = z.string().trim().email().max(320).transform((value) => value.toLowerCase())
const registerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: emailSchema,
  password: z.string().min(10).max(128),
  preferredLanguage: z.enum(['uz', 'en', 'ru']).default('uz'),
})
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) })
const mfaVerifySchema = z.object({ challengeId: z.string().uuid(), code: z.string().trim().regex(/^\d{6}$/) })
const tokenSchema = z.object({ token: z.string().min(32).max(512) })
const resetSchema = tokenSchema.extend({ password: z.string().min(10).max(128) })

function hashOpaqueToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function readCookie(req, name) {
  const prefix = `${name}=`
  const pair = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix))
  return pair ? decodeURIComponent(pair.slice(prefix.length)) : undefined
}

function cookieOptions(config, maxAge) {
  return {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge,
  }
}

async function storeRefreshToken(client, userId) {
  const config = getConfig()
  const value = crypto.randomBytes(48).toString('base64url')
  const expiresAt = new Date(Date.now() + config.JWT_REFRESH_DAYS * 24 * 60 * 60 * 1000)
  await client.refreshToken.create({ data: { userId, tokenHash: hashOpaqueToken(value), expiresAt } })
  return { value, expiresAt }
}

function makeAccessToken(user) {
  const config = getConfig()
  return jwt.sign({ type: 'access', role: user.role.code }, config.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: user.id,
    issuer: 'kitobxona-api',
    audience: 'kitobxona-client',
    expiresIn: config.JWT_ACCESS_TTL,
  })
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role.code,
    preferredLanguage: user.preferredLanguage,
    emailVerified: Boolean(user.emailVerifiedAt),
    avatarUrl: user.avatarUrl,
  }
}

function setRefreshCookie(res, token) {
  const config = getConfig()
  const maxAge = config.JWT_REFRESH_DAYS * 24 * 60 * 60 * 1000
  res.cookie('kitobxona_refresh', token, cookieOptions(config, maxAge))
}

async function verificationEmail(user, rawToken) {
  const config = getConfig()
  const link = new URL('/verify-email', config.FRONTEND_URL)
  link.searchParams.set('token', rawToken)
  await sendMail({
    to: user.email,
    subject: 'Verify your Kitobxona account',
    text: `Verify your email address: ${link.toString()}`,
    html: `<p>Verify your email address to activate your Kitobxona account.</p><p><a href="${link.toString()}">Verify email</a></p>`,
  })
}

// ---- Administrator second step: 6-digit code emailed to the admin's own address ----
const ADMIN_ROLES = new Set(['ADMIN', 'SUPERADMIN'])
const MFA_TTL_MS = 10 * 60 * 1000
const MFA_MAX_ATTEMPTS = 5
const MFA_RESEND_COOLDOWN_MS = 30 * 1000

function hashMfaCode(challengeId, code) {
  return crypto.createHmac('sha256', getConfig().JWT_ACCESS_SECRET).update(`${challengeId}:${code}`).digest('hex')
}

function maskEmail(email) {
  const [local, domain] = email.split('@')
  return `${local.slice(0, 2)}***@${domain}`
}

async function startAdminChallenge(user) {
  if (!getConfig().isEmailConfigured) {
    throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Administrator sign-in requires email delivery, which is not configured')
  }
  const recent = await prisma.adminLoginChallenge.findFirst({
    where: { userId: user.id, usedAt: null, createdAt: { gt: new Date(Date.now() - MFA_RESEND_COOLDOWN_MS) } },
  })
  if (recent) throw new AppError(429, 'MFA_COOLDOWN', 'A code was just sent. Wait a few seconds before requesting another')
  const id = crypto.randomUUID()
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0')
  await prisma.$transaction([
    prisma.adminLoginChallenge.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } }),
    prisma.adminLoginChallenge.create({ data: { id, userId: user.id, codeHash: hashMfaCode(id, code), expiresAt: new Date(Date.now() + MFA_TTL_MS) } }),
  ])
  try {
    await sendMail({
      to: user.email,
      redirect: false,
      subject: `Kitobxona admin kirish kodi: ${code}`,
      text: `Admin panelga kirish kodingiz: ${code}\nKod 10 daqiqa amal qiladi. Agar bu siz bo'lmasangiz, parolingizni almashtiring va bu xatga e'tibor bermang.`,
      html: `<p>Admin panelga kirish kodingiz:</p><p style="font-size:28px;letter-spacing:6px"><strong>${code}</strong></p><p>Kod 10 daqiqa amal qiladi. Agar bu siz bo‘lmasangiz, parolingizni almashtiring va bu xatga e’tibor bermang.</p>`,
    })
  } catch (error) {
    await prisma.adminLoginChallenge.update({ where: { id }, data: { usedAt: new Date() } })
    throw new AppError(503, 'EMAIL_DELIVERY_FAILED', 'The sign-in code could not be sent. Try again shortly')
  }
  return id
}

async function openSession(res, user) {
  const refresh = await storeRefreshToken(prisma, user.id)
  setRefreshCookie(res, refresh.value)
  return { accessToken: makeAccessToken(user), expiresIn: getConfig().JWT_ACCESS_TTL, user: publicUser(user) }
}

router.post('/register', authLimit, validate({ body: registerSchema }), async (req, res) => {
  const config = getConfig()
  if (!config.isEmailConfigured && !config.isAutoVerifyEmails) throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Email verification is not configured')

  const { name, email, password, preferredLanguage } = req.validated.body
  const [userRole, freePlan] = await Promise.all([
    prisma.role.findUnique({ where: { code: 'USER' } }),
    prisma.membershipPlan.findUnique({ where: { code: 'FREE' } }),
  ])
  if (!userRole || !freePlan) throw new AppError(503, 'SERVICE_NOT_INITIALIZED', 'Required reference data has not been seeded')

  const passwordHash = await bcrypt.hash(password, 12)
  const rawToken = crypto.randomBytes(32).toString('base64url')
  const tokenHash = hashOpaqueToken(rawToken)
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
  const autoVerify = config.isAutoVerifyEmails
  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: { name, email, passwordHash, roleId: userRole.id, preferredLanguage, emailVerifiedAt: autoVerify ? new Date() : null },
      include: { role: { select: { code: true } } },
    })
    await tx.subscription.create({ data: { userId: created.id, planId: freePlan.id, status: 'ACTIVE' } })
    if (!autoVerify) await tx.emailVerificationToken.create({ data: { userId: created.id, tokenHash, expiresAt } })
    return created
  })
  if (!autoVerify) {
    try {
      await verificationEmail(user, rawToken)
    } catch (error) {
      req.log?.error?.({ err: error }, 'Verification email delivery failed')
      throw new AppError(503, 'EMAIL_DELIVERY_FAILED', 'Your account was created, but verification email delivery failed. Request a new verification email.')
    }
  }
  return res.status(201).json({ data: { user: publicUser(user), message: 'Check your email to verify your account' } })
})

router.post('/login', authLimit, validate({ body: loginSchema }), async (req, res) => {
  const { email, password } = req.validated.body
  const user = await prisma.user.findUnique({
    where: { email },
    include: { role: { select: { code: true } } },
  })
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect')
  }
  if (!user.isActive) throw new AppError(403, 'ACCOUNT_DISABLED', 'This account has been disabled')
  if (!user.emailVerifiedAt) throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email address before signing in')

  if (ADMIN_ROLES.has(user.role.code)) {
    const challengeId = await startAdminChallenge(user)
    req.log?.info?.({ userId: user.id, event: 'admin_mfa_sent' }, 'Admin sign-in code sent')
    return res.status(202).json({ data: { mfaRequired: true, challengeId, emailHint: maskEmail(user.email), expiresInSec: MFA_TTL_MS / 1000 } })
  }
  return res.json({ data: await openSession(res, user) })
})

router.post('/login/verify', authLimit, validate({ body: mfaVerifySchema }), async (req, res) => {
  const { challengeId, code } = req.validated.body
  const invalid = () => new AppError(401, 'INVALID_MFA_CODE', 'The code is incorrect or has expired')
  const challenge = await prisma.adminLoginChallenge.findUnique({
    where: { id: challengeId },
    include: { user: { include: { role: { select: { code: true } } } } },
  })
  if (!challenge || challenge.usedAt || challenge.expiresAt <= new Date() || challenge.attempts >= MFA_MAX_ATTEMPTS) throw invalid()
  const user = challenge.user
  if (!user.isActive || !user.emailVerifiedAt || !ADMIN_ROLES.has(user.role.code)) throw invalid()

  const expected = Buffer.from(challenge.codeHash, 'hex')
  const actual = Buffer.from(hashMfaCode(challenge.id, code), 'hex')
  if (!crypto.timingSafeEqual(expected, actual)) {
    await prisma.adminLoginChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } })
    req.log?.warn?.({ userId: user.id, event: 'admin_mfa_failed' }, 'Admin sign-in code rejected')
    throw invalid()
  }
  // Single use: only one concurrent request can flip usedAt from null.
  const claimed = await prisma.adminLoginChallenge.updateMany({ where: { id: challenge.id, usedAt: null }, data: { usedAt: new Date() } })
  if (claimed.count !== 1) throw invalid()
  req.log?.info?.({ userId: user.id, event: 'admin_mfa_ok' }, 'Admin signed in with email code')
  return res.json({ data: await openSession(res, user) })
})

router.post('/refresh', refreshLimit, async (req, res) => {
  const rawToken = readCookie(req, 'kitobxona_refresh')
  if (!rawToken) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'A valid refresh token is required')
  const config = getConfig()
  const now = new Date()
  const newValue = crypto.randomBytes(48).toString('base64url')
  const newId = crypto.randomUUID()
  const newExpiresAt = new Date(Date.now() + config.JWT_REFRESH_DAYS * 24 * 60 * 60 * 1000)
  const result = await prisma.$transaction(async (tx) => {
    const stored = await tx.refreshToken.findUnique({
      where: { tokenHash: hashOpaqueToken(rawToken) },
      include: { user: { include: { role: { select: { code: true } } } } },
    })
    if (!stored || stored.revokedAt || stored.expiresAt <= now || !stored.user.isActive || !stored.user.emailVerifiedAt) return null
    const changed = await tx.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now, replacedBy: newId },
    })
    if (changed.count !== 1) return null
    await tx.refreshToken.create({
      data: { id: newId, userId: stored.userId, tokenHash: hashOpaqueToken(newValue), expiresAt: newExpiresAt },
    })
    return stored.user
  })
  if (!result) {
    res.clearCookie('kitobxona_refresh', cookieOptions(config, 0))
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'The refresh token is invalid or expired')
  }
  setRefreshCookie(res, newValue)
  return res.json({ data: { accessToken: makeAccessToken(result), expiresIn: config.JWT_ACCESS_TTL, user: publicUser(result) } })
})

router.post('/logout', async (req, res) => {
  const config = getConfig()
  const rawToken = readCookie(req, 'kitobxona_refresh')
  if (rawToken) {
    await prisma.refreshToken.updateMany({
      where: { tokenHash: hashOpaqueToken(rawToken), revokedAt: null },
      data: { revokedAt: new Date() },
    })
  }
  res.clearCookie('kitobxona_refresh', cookieOptions(config, 0))
  return res.status(204).end()
})

router.post('/verify-email', authLimit, validate({ body: tokenSchema }), async (req, res) => {
  const tokenHash = hashOpaqueToken(req.validated.body.token)
  const now = new Date()
  const record = await prisma.emailVerificationToken.findUnique({ where: { tokenHash } })
  if (!record || record.usedAt || record.expiresAt <= now) {
    throw new AppError(400, 'INVALID_VERIFICATION_TOKEN', 'The verification link is invalid or expired')
  }
  await prisma.$transaction([
    prisma.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: now } }),
    prisma.emailVerificationToken.update({ where: { id: record.id }, data: { usedAt: now } }),
  ])
  return res.json({ data: { verified: true } })
})

router.post('/verification/resend', authLimit, validate({ body: z.object({ email: emailSchema }) }), async (req, res) => {
  const config = getConfig()
  if (!config.isEmailConfigured) throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Email delivery is not configured')
  const user = await prisma.user.findUnique({ where: { email: req.validated.body.email } })
  if (user && !user.emailVerifiedAt && user.isActive) {
    const rawToken = crypto.randomBytes(32).toString('base64url')
    await prisma.emailVerificationToken.create({
      data: { userId: user.id, tokenHash: hashOpaqueToken(rawToken), expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
    })
    await verificationEmail(user, rawToken)
  }
  return res.status(202).json({ data: { message: 'If the account exists, a verification email has been sent' } })
})

router.post('/password/forgot', authLimit, validate({ body: z.object({ email: emailSchema }) }), async (req, res) => {
  const config = getConfig()
  if (!config.isEmailConfigured) throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Password reset delivery is not configured')
  const user = await prisma.user.findUnique({ where: { email: req.validated.body.email } })
  if (user && user.isActive && user.emailVerifiedAt) {
    const rawToken = crypto.randomBytes(32).toString('base64url')
    const link = new URL('/reset-password', config.FRONTEND_URL)
    link.searchParams.set('token', rawToken)
    await prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: hashOpaqueToken(rawToken), expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
    })
    await sendMail({
      to: user.email,
      subject: 'Reset your Kitobxona password',
      text: `Use this link within one hour to reset your password: ${link.toString()}`,
      html: `<p>This link expires in one hour.</p><p><a href="${link.toString()}">Reset password</a></p>`,
    })
  }
  return res.status(202).json({ data: { message: 'If the account exists, password reset instructions have been sent' } })
})

router.post('/password/reset', authLimit, validate({ body: resetSchema }), async (req, res) => {
  const { token, password } = req.validated.body
  const now = new Date()
  const reset = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashOpaqueToken(token) } })
  if (!reset || reset.usedAt || reset.expiresAt <= now) {
    throw new AppError(400, 'INVALID_RESET_TOKEN', 'The password reset link is invalid or expired')
  }
  const passwordHash = await bcrypt.hash(password, 12)
  await prisma.$transaction([
    prisma.user.update({ where: { id: reset.userId }, data: { passwordHash } }),
    prisma.passwordResetToken.update({ where: { id: reset.id }, data: { usedAt: now } }),
    prisma.refreshToken.updateMany({ where: { userId: reset.userId, revokedAt: null }, data: { revokedAt: now } }),
  ])
  return res.json({ data: { message: 'Password has been reset. Sign in with your new password.' } })
})

router.get('/me', authenticate, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.auth.id },
    select: { id: true, email: true, name: true, role: { select: { code: true } }, preferredLanguage: true, emailVerifiedAt: true, avatarUrl: true },
  })
  return res.json({ data: { ...user, role: user.role.code, emailVerified: Boolean(user.emailVerifiedAt) } })
})

module.exports = router
