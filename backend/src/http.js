export class HttpError extends Error {
  constructor(status, code, message, fields, details) {
    super(message)
    Object.assign(this, { status, code, fields, details })
  }
}

export function respond(res, data, status = 200, meta = {}) {
  res.status(status).json({ data, meta: { requestId: res.locals.requestId, ...meta } })
}

export function validate(schema, input) {
  const result = schema.safeParse(input)
  if (result.success) return result.data
  throw new HttpError(422, 'INVALID_INPUT', 'Check the highlighted fields.', result.error.issues.map(issue => ({
    path: issue.path.join('.'), message: issue.message,
  })))
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error)
  let publicError = error
  if (!(error instanceof HttpError)) {
    if (error.type === 'entity.parse.failed') publicError = new HttpError(400, 'BAD_JSON', 'Send valid JSON.')
    else if (error.type === 'entity.too.large') publicError = new HttpError(413, 'BODY_TOO_LARGE', 'Request body is too large.')
    else if (error.code === 11000) publicError = new HttpError(409, 'EMAIL_IN_USE', 'An account already uses this email.')
    else {
      console.error({ requestId: res.locals.requestId, category: error.name })
      publicError = new HttpError(500, 'INTERNAL_ERROR', 'Something went wrong. Try again.')
    }
  }
  const { status, code, message, fields, details } = publicError
  res.status(status).json({ error: { code, message, fields, details, requestId: res.locals.requestId } })
}
