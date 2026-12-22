const dotenv = require('dotenv')
const { z } = require('zod')

dotenv.config()

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  FRONTEND_URL: z.string().url().default('http://localhost:5173'),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ENDPOINT: z.string().url().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false'),
  // Development only: keep files on local disk (backend/storage) instead of S3/MinIO. Ignored in production.
  STORAGE_DRIVER: z.enum(['s3', 'local']).default('s3'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().email().optional(),
  // HTTPS email API (works where outbound SMTP ports are blocked, e.g. Render free tier).
  BREVO_API_KEY: z.string().optional(),
  BREVO_SENDER_EMAIL: z.string().email().optional(),
  BREVO_SENDER_NAME: z.string().default('Kitobxona'),
  // Temporary: when set, every outgoing email is delivered to this address instead of the real
  // recipient (original recipient is shown in the subject). Remove it to send to real users.
  MAIL_REDIRECT_TO: z.string().email().optional(),
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
  // Development only: new accounts are verified at signup without an email. Ignored in production.
  AUTO_VERIFY_EMAILS: z.enum(['true', 'false']).default('false'),
})

let cached

function getConfig() {
  if (cached) return cached
  const parsed = configSchema.safeParse(process.env)
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ')
    throw new Error(`Invalid or missing environment configuration: ${fields}`)
  }
  const env = parsed.data
  cached = Object.freeze({
    ...env,
    corsOrigins: env.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean),
    isProduction: env.NODE_ENV === 'production',
    isBrevoConfigured: Boolean(env.BREVO_API_KEY && env.BREVO_SENDER_EMAIL),
    isEmailConfigured: Boolean((env.BREVO_API_KEY && env.BREVO_SENDER_EMAIL) || (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD && env.SMTP_FROM)),
    isLocalStorage: env.NODE_ENV !== 'production' && env.STORAGE_DRIVER === 'local',
    isStorageConfigured: (env.NODE_ENV !== 'production' && env.STORAGE_DRIVER === 'local') || Boolean(env.S3_BUCKET && env.S3_REGION && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY),
    isAutoVerifyEmails: env.NODE_ENV !== 'production' && env.AUTO_VERIFY_EMAILS === 'true',
  })
  return cached
}

module.exports = { getConfig }
