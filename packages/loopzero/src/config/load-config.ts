import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loopZeroConfigSchema } from './schema.js'
import { LoopZeroConfigError } from './errors.js'
import type { LoopZeroConfig } from './schema.js'

const CONFIG_FILE = 'loopzero.config.ts'

export async function loadConfig(dir: string): Promise<LoopZeroConfig> {
  const configPath = resolve(dir, CONFIG_FILE)

  if (!existsSync(configPath)) {
    return loopZeroConfigSchema.parse({})
  }

  let mod: Record<string, unknown>
  try {
    mod = await import(pathToFileURL(configPath).href)
  } catch (err) {
    throw new LoopZeroConfigError(
      [{ field: '_file', message: (err as Error).message }],
      configPath,
    )
  }

  const userConfig = mod.default

  if (userConfig == null || typeof userConfig !== 'object') {
    throw new LoopZeroConfigError(
      [
        {
          field: '_export',
          message:
            'loopzero.config.ts must use export default defineConfig({...})',
        },
      ],
      configPath,
    )
  }

  const result = loopZeroConfigSchema.safeParse(userConfig)

  if (!result.success) {
    const issues = result.error.issues.map((i) => ({
      field: i.path.join('.'),
      message: i.message,
    }))
    throw new LoopZeroConfigError(issues, configPath)
  }

  return result.data
}
