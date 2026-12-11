import { z } from 'zod'

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  WEB_ORIGIN: z.url(),
  MONGO_URI: z.string().regex(/^mongodb(\+srv)?:\/\//),
  JWT_SECRET: z.string().min(43),
  AI_SEARCH_ENABLED: z.enum(['true', 'false', '']).default('false'),
  AI_SEARCH_API_KEY: z.string().trim().optional(),
  AI_SEARCH_MODEL: z.string().trim().optional(),
  AI_SEARCH_TIMEOUT_MS: z.preprocess(value => value === '' ? undefined : value, z.coerce.number().int().min(1000).max(22000).default(18000)),
  AI_SEARCH_CACHE_SECONDS: z.preprocess(value => value === '' ? undefined : value, z.coerce.number().int().min(0).max(900).default(300)),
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
  const aiSearch = {
    enabled: parsed.data.AI_SEARCH_ENABLED === 'true', apiKey: parsed.data.AI_SEARCH_API_KEY,
    model: parsed.data.AI_SEARCH_MODEL || 'gpt-5.4-mini', timeoutMs: parsed.data.AI_SEARCH_TIMEOUT_MS,
    cacheMs: parsed.data.AI_SEARCH_CACHE_SECONDS * 1000,
  }
  return { production, port: PORT, origin: WEB_ORIGIN, mongoUri: MONGO_URI, secret: JWT_SECRET, aiSearch }
}
