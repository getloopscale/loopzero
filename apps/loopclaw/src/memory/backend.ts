import type { AgentOptions, Plugin } from 'loopzero-sdk'

import { LoopClawConfigError } from '../control-plane/errors.js'

export const MEMORY_BACKENDS = ['builtin', 'loopmem', 'mem0', 'honcho', 'supermemory', 'sdk-memory'] as const
export type MemoryBackendName = (typeof MEMORY_BACKENDS)[number]

/** What the selected backend adds to the SDK's own memory. */
export interface MemoryBackend {
  readonly name: MemoryBackendName
  /** A hosted backend: the SDK mirrors every saved fact to its plugin and recalls from it first. */
  readonly mirrored: boolean
  /** Options added to every agent: the hosted plugin, or `sdk-memory`'s `memoryProvider`. */
  agentOptions(): Promise<Partial<AgentOptions>>
}

type Importer = (specifier: string) => Promise<Record<string, unknown>>
const defaultImporter: Importer = (specifier) => import(specifier) as Promise<Record<string, unknown>>

const ADAPTERS = {
  mem0: { pkg: 'loopzero-memory-mem0', factory: 'mem0Memory', key: 'MEM0_API_KEY', peer: 'mem0ai' },
  honcho: {
    pkg: 'loopzero-memory-honcho',
    factory: 'honchoMemory',
    key: 'HONCHO_API_KEY',
    peer: '@honcho-ai/sdk',
  },
  supermemory: {
    pkg: 'loopzero-memory-supermemory',
    factory: 'supermemoryMemory',
    key: 'SUPERMEMORY_API_KEY',
    peer: 'supermemory',
  },
} as const

/** `LOOPCLAW_MEMORY_BACKEND`: `builtin` (default), `loopmem`, `mem0`, `honcho`, `supermemory` or `sdk-memory`. */
export function memoryBackendName(env: Readonly<Record<string, string | undefined>>): MemoryBackendName {
  const raw = (env.LOOPCLAW_MEMORY_BACKEND ?? '').trim().toLowerCase()
  if (raw === '') return 'builtin'
  const found = MEMORY_BACKENDS.find((name) => name === raw)
  if (found === undefined) {
    throw new LoopClawConfigError(`LOOPCLAW_MEMORY_BACKEND must be one of ${MEMORY_BACKENDS.join(', ')}, got "${raw}"`, { variable: 'LOOPCLAW_MEMORY_BACKEND' })
  }
  return found
}

/** The memory plugin of a hosted backend, imported on first use so a backend nobody asks for costs nothing. */
function hostedPlugin(name: keyof typeof ADAPTERS, apiKey: string, importer: Importer): () => Promise<Plugin> {
  const spec = ADAPTERS[name]
  let plugin: Promise<Plugin> | undefined
  return () =>
    (plugin ??= (async () => {
      let mod: Record<string, unknown>
      try {
        mod = await importer(spec.pkg)
      } catch (error) {
        throw new Error(`LOOPCLAW_MEMORY_BACKEND=${name} needs ${spec.pkg} and ${spec.peer} installed (${String(error)})`)
      }
      const made = (mod[spec.factory] as (options: { apiKey: string }) => Plugin)({ apiKey })
      if (made.kind !== 'memory') throw new Error(`${spec.pkg} did not return a memory plugin`)
      return made
    })())
}

/**
 * LoopMem, LoopScale's own memory server: `LOOPMEM_URL` says where it answers, and `LOOPMEM_API_KEY`
 * is its key when it has one. The SDK mirrors each saved fact to it, as it does to a hosted backend.
 */
function loopmemBackend(env: Readonly<Record<string, string | undefined>>, importer: Importer): MemoryBackend {
  const baseUrl = env.LOOPMEM_URL?.trim() ?? ''
  if (baseUrl === '') {
    throw new LoopClawConfigError('LOOPCLAW_MEMORY_BACKEND=loopmem needs LOOPMEM_URL, the address of the LoopMem server', {
      variable: 'LOOPMEM_URL',
    })
  }
  const apiKey = env.LOOPMEM_API_KEY?.trim() ?? ''
  let plugin: Promise<Plugin> | undefined
  const load = async (): Promise<Plugin> => {
    let mod: Record<string, unknown>
    try {
      mod = await importer('loopzero-memory-loopmem')
    } catch (error) {
      throw new Error(`LOOPCLAW_MEMORY_BACKEND=loopmem needs loopzero-memory-loopmem installed (${String(error)})`)
    }
    const made = (mod.loopmemMemory as (options: { baseUrl: string; apiKey?: string }) => Plugin)({
      baseUrl,
      ...(apiKey === '' ? {} : { apiKey }),
    })
    if (made.kind !== 'memory') throw new Error('loopzero-memory-loopmem did not return a memory plugin')
    return made
  }
  return {
    name: 'loopmem',
    mirrored: true,
    agentOptions: async () => ({ plugins: [await (plugin ??= load())] }),
  }
}

/**
 * The backend `LOOPCLAW_MEMORY_BACKEND` selects. The hosted adapters take their key from
 * `MEM0_API_KEY`, `HONCHO_API_KEY` or `SUPERMEMORY_API_KEY`; `sdk-memory` hands the SDK its
 * markdown provider; the SDK mirrors facts to the hosted plugin itself. Absent or `builtin`: undefined, the built-in store alone.
 */
export function memoryBackend(env: Readonly<Record<string, string | undefined>>, importer: Importer = defaultImporter): MemoryBackend | undefined {
  const name = memoryBackendName(env)
  if (name === 'builtin') return undefined
  if (name === 'sdk-memory') {
    return {
      name,
      mirrored: false,
      async agentOptions() {
        let mod: Record<string, unknown>
        try {
          mod = await importer('loopzero-sdk-memory')
        } catch (error) {
          throw new Error(`LOOPCLAW_MEMORY_BACKEND=sdk-memory needs loopzero-sdk-memory installed (${String(error)})`)
        }
        return {
          memoryProvider: (mod.createInMemoryMarkdownProvider as () => unknown)(),
        } as Partial<AgentOptions>
      },
    }
  }
  if (name === 'loopmem') return loopmemBackend(env, importer)
  const apiKey = env[ADAPTERS[name].key]?.trim() ?? ''
  if (apiKey === '') {
    throw new LoopClawConfigError(`LOOPCLAW_MEMORY_BACKEND=${name} needs ${ADAPTERS[name].key}`, {
      variable: ADAPTERS[name].key,
    })
  }
  const plugin = hostedPlugin(name, apiKey, importer)
  return {
    name,
    mirrored: true,
    agentOptions: async () => ({ plugins: [await plugin()] }),
  }
}
