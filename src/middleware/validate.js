const { AppError } = require('../lib/errors')

function validate(schemas) {
  return (req, res, next) => {
    const validated = {}
    for (const key of ['params', 'query', 'body']) {
      if (!schemas[key]) continue
      const result = schemas[key].safeParse(req[key])
      if (!result.success) {
        return next(new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', result.error.issues))
      }
      validated[key] = result.data
    }
    req.validated = validated
    return next()
  }
}

module.exports = { validate }
