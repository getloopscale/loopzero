/**
 * Write the declarations LoopZero generates into `<project>/node_modules/.loopzero/` without a Vite
 * server.
 *
 * `client.d.ts` declares `@loopzero/client`, `actions.d.ts` declares `@loopzero/actions` and
 * `agents.d.ts` declares `@loopzero/agents`. They are git-ignored and only the Vite plugins wrote
 * them, so a fresh checkout failed `tsc` with TS2307 until someone ran `dev` or `build`. This runs
 * the plugins' own emitters, with options from the same resolver the plugins use.
 */
import { loadConfig } from '../config/load-config.js'
import { emitActionsDts } from '../vite-plugin/actions-virtual-module.js'
import { emitAgentsDts } from '../vite-plugin/agents-typed-client.js'
import { emitClientDts } from '../vite-plugin/app-typed-client.js'
import { resolveGeneratedTypesEmitters } from '../vite-plugin/generated-types.js'
import { emitServicesClients } from '../vite-plugin/services-typed-client.js'

interface GeneratedTypesFailure {
  /** The declaration that could not be written. */
  file: string
  cause: unknown
}

/** One or more generated declarations could not be written. Names each one and why. */
export class GeneratedTypesError extends Error {
  readonly failures: readonly GeneratedTypesFailure[]
  /** The declarations that were written before or beside the failures. */
  readonly written: readonly string[]

  constructor(failures: readonly GeneratedTypesFailure[], written: readonly string[]) {
    const lines = failures.map(
      (failure) =>
        `  - ${failure.file}: ${failure.cause instanceof Error ? failure.cause.message : String(failure.cause)}`,
    )
    super(`Could not write the generated declarations:\n${lines.join('\n')}`)
    this.name = 'GeneratedTypesError'
    this.failures = failures
    this.written = written
  }
}

interface WriteGeneratedTypesOptions {
  /** The project root, where `loopzero.config.ts` lives. */
  projectRoot: string
  /**
   * Receives the typed-client generator's messages for config `services`. That step fetches each
   * service's OpenAPI spec and skips a service that is not running, so its messages are warnings.
   */
  warn?: (message: string) => void
}

/**
 * Write every generated declaration for the project and return the absolute paths written.
 *
 * `serverDir`, `agentsDir` and `services` come from the project's `loopzero.config.ts`, loaded the
 * way `loopzero build` and `loopzero dev` load it. A config that does not load throws its
 * `LoopZeroConfigError`; a declaration that cannot be written throws `GeneratedTypesError` after
 * the others were attempted.
 */
export async function writeGeneratedTypes(
  options: WriteGeneratedTypesOptions,
): Promise<{ written: string[] }> {
  const { projectRoot } = options
  const config = await loadConfig(projectRoot)
  const emitters = resolveGeneratedTypesEmitters({
    projectRoot,
    serverDir: config.serverDir,
    agentsDir: config.agentsDir,
  })

  const written: string[] = []
  const failures: GeneratedTypesFailure[] = []
  const attempt = async (file: string, emit: () => Promise<string> | string): Promise<void> => {
    try {
      written.push(await emit())
    } catch (cause) {
      failures.push({ file, cause })
    }
  }

  await attempt('client.d.ts', async () => (await emitClientDts(emitters.client)).path)
  await attempt('actions.d.ts', () => emitActionsDts(emitters.actions))
  await attempt('agents.d.ts', () => emitAgentsDts(emitters.agents))

  if (Object.keys(config.services).length > 0) {
    const warn =
      options.warn ??
      ((message: string): void => {
        console.warn(`[services-typed-client] ${message}`)
      })
    written.push(
      ...(await emitServicesClients({ cwd: projectRoot, services: config.services, log: warn })),
    )
  }

  if (failures.length > 0) throw new GeneratedTypesError(failures, written)
  return { written }
}
