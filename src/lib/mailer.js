const nodemailer = require('nodemailer')
const { getConfig } = require('../config')
const { AppError } = require('./errors')

// Brevo transactional email over HTTPS (port 443). Used when BREVO_API_KEY is set, because
// some hosts (Render free tier) block outbound SMTP ports.
async function sendViaBrevo(config, { to, subject, text, html }) {
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': config.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: config.BREVO_SENDER_EMAIL, name: config.BREVO_SENDER_NAME },
      to: [{ email: to }],
      subject,
      ...(html ? { htmlContent: html } : {}),
      ...(text ? { textContent: text } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) {
    console.error(`Brevo email request failed with status ${response.status}`)
    throw new AppError(502, 'EMAIL_DELIVERY_FAILED', 'Email delivery failed')
  }
}

// `redirect: false` is for security codes: they must reach the account owner, never a test inbox.
async function sendMail({ to, subject, text, html, redirect = true }) {
  const config = getConfig()
  if (!config.isEmailConfigured) {
    throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Email delivery is not configured')
  }
  if (redirect && config.MAIL_REDIRECT_TO) {
    subject = `[${to}] ${subject}`
    to = config.MAIL_REDIRECT_TO
  }
  if (config.isBrevoConfigured) return sendViaBrevo(config, { to, subject, text, html })
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE === 'true',
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD },
  })
  await transport.sendMail({ from: config.SMTP_FROM, to, subject, text, html })
}

module.exports = { sendMail }
