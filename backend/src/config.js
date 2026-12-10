import { z } from 'zod'

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  WEB_ORIGIN: z.url(),
  MONGO_URI: z.string().regex(/^mongodb(\+srv)?:\/\//),
  JWT_SECRET: z.string().min(43),
})

export function readConfig(env = process.env) {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    throw new Error('Invalid configuration: ' + parsed.error.issues.map(issue => issue.path.join('.')).join(', '))
  }
  const { NODE_ENV, PORT, WEB_ORIGIN, MONGO_URI, JWT_SECRET } = parsed.data
  const production = NODE_ENV === 'production'
  const origin = new URL(WEB_ORIGIN)
  if (origin.origin !== WEB_ORIGIN || !['https:', 'http:'].includes(origin.protocol) ||
      (production && origin.protocol !== 'https:')) {
    throw new Error('WEB_ORIGIN must be a bare origin and use HTTPS in production.')
  }
  return { production, port: PORT, origin: WEB_ORIGIN, mongoUri: MONGO_URI, secret: JWT_SECRET }
}
