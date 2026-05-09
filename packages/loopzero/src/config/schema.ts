import { z } from 'zod'

export const rateLimitSchema = z.object({
  windowMs: z.number().min(1),
  max: z.number().int().min(1),
})

export const loopZeroConfigSchema = z.object({
  appDir: z.string().default('app'),
  serverDir: z.string().default('server'),
  port: z.number().int().min(1).max(65535).default(3000),
  ssr: z.boolean().default(false),
  rateLimit: rateLimitSchema.optional(),
})

export type LoopZeroConfig = z.infer<typeof loopZeroConfigSchema>
