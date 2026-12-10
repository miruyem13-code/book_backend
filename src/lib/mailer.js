const nodemailer = require('nodemailer')
const { getConfig } = require('../config')
const { AppError } = require('./errors')

async function sendMail({ to, subject, text, html }) {
  const config = getConfig()
  if (!config.isEmailConfigured) {
    throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Email delivery is not configured')
  }
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE === 'true',
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD },
  })
  await transport.sendMail({ from: config.SMTP_FROM, to, subject, text, html })
}

module.exports = { sendMail }
