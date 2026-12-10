class AppError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.name = 'AppError'
    this.status = status
    this.code = code
    this.details = details
    Error.captureStackTrace?.(this, AppError)
  }
}

function notFound(message = 'Resource not found') {
  return new AppError(404, 'NOT_FOUND', message)
}

function handleError(error, req, res, next) {
  if (res.headersSent) return next(error)

  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } })
  }
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'REQUEST_TOO_LARGE', message: 'Request body exceeds the allowed size' } })
  }
  if (error?.name === 'ZodError') {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', details: error.issues },
    })
  }
  if (error?.code === 'P2002') {
    return res.status(409).json({ error: { code: 'CONFLICT', message: 'A record with these values already exists' } })
  }
  if (error?.code === 'P2025') {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Resource not found' } })
  }
  if (error?.code === 'P2003') {
    return res.status(409).json({ error: { code: 'RELATION_CONFLICT', message: 'The record is still in use' } })
  }
  if (error instanceof AppError) {
    const payload = { code: error.code, message: error.message }
    if (error.details !== undefined) payload.details = error.details
    return res.status(error.status).json({ error: payload })
  }

  req.log?.error?.({ err: error }, 'Unhandled request error')
  if (!req.log) console.error('Unhandled request error', error)
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } })
}

module.exports = { AppError, notFound, handleError }
