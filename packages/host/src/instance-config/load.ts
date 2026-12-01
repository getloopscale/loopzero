import { InstanceConfigError } from './errors.js'
import { readInstanceFile } from './include.js'
import type { ResolvedPath } from './path.js'

export function loadInstanceConfig(
  resolved: ResolvedPath,
  declared: ReadonlySet<string> | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined {
  let values: Readonly<Record<string, string>>
  try {
    values = readInstanceFile(resolved.path).values
  } catch (error) {
    if (error instanceof InstanceConfigError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (resolved.explicit) {
        throw new InstanceConfigError(
          'instance_config_missing',
          `${resolved.variable} points to a file that does not exist: ${resolved.path}`,
          { variable: resolved.variable },
        )
      }
      return undefined
    }
    throw new InstanceConfigError('instance_config_unreadable', `cannot read ${resolved.path}`, {
      cause: error,
    })
  }
  for (const [key, value] of Object.entries(values)) {
    if ((declared === undefined || declared.has(key)) && env[key] === undefined) env[key] = value
  }
  return resolved.path
}

/**
 * The configuration file and every file it includes, the main file first, as absolute paths.
 * Empty when the main file does not exist; an include that cannot be followed throws.
 */
export function instanceConfigFiles(path: string): string[] {
  const files: string[] = []
  try {
    readInstanceFile(path, files)
  } catch (error) {
    if (error instanceof InstanceConfigError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new InstanceConfigError('instance_config_unreadable', `cannot read ${path}`, {
      cause: error,
    })
  }
  return files
}
