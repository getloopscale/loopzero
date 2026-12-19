/**
 * The options of every emitter that writes a declaration into `<project>/node_modules/.loopzero/`.
 *
 * The Vite plugins (`loopzero dev`, `loopzero build`) and `loopzero types` / `loopzero check` all
 * build their emitter options here, so the four commands write the same files from the same
 * project layout. Nothing in this module needs a Vite server.
 */
import { resolve } from 'node:path'

import { BUILD_OUTPUT_DIR } from '../config/build-output.js'
import { generateManifest } from '../server/internal-api.js'

import type { ActionsDtsOptions } from './actions-virtual-module.js'
import type { AgentsTypedClientPluginOptions } from './agents-typed-client.js'
import type { AppTypedClientPluginOptions } from './app-typed-client.js'

/**
 * Where the generated declarations land, relative to the project root: the build output directory's
 * default, whatever `distDir` says, because the project's `tsconfig.json` names this one path.
 */
const GENERATED_TYPES_DIR = BUILD_OUTPUT_DIR

export interface GeneratedTypesLayout {
  /** Absolute project root. */
  projectRoot: string
  /** Config `serverDir`, relative to the project root. Defaults to `"server"`. */
  serverDir?: string
  /** Config `agentsDir`, relative to the project root. Defaults to `"agents"`. */
  agentsDir?: string
}

export interface GeneratedTypesEmitters {
  /** `client.d.ts`, the `@loopzero/client` module. */
  client: AppTypedClientPluginOptions
  /** `actions.d.ts`, the `@loopzero/actions` module. */
  actions: ActionsDtsOptions
  /** `agents.d.ts`, the `@loopzero/agents` module. */
  agents: AgentsTypedClientPluginOptions
}

export function resolveGeneratedTypesEmitters(
  layout: GeneratedTypesLayout,
): GeneratedTypesEmitters {
  const { projectRoot } = layout
  const serverDirAbs = resolve(projectRoot, layout.serverDir ?? 'server')
  const agentsDirName = layout.agentsDir ?? 'agents'
  const distDir = resolve(projectRoot, GENERATED_TYPES_DIR)
  return {
    client: { cwd: projectRoot, serverDir: serverDirAbs, distDir, agentsDir: agentsDirName },
    actions: { serverDir: serverDirAbs, distDir },
    agents: {
      projectRoot,
      agentsDir: agentsDirName,
      distDir,
      // Agents live at <projectRoot>/<agentsDir>; generateManifest scans them via the project root
      // and the agents dir name (#95 follow-up).
      scanManifest: () => generateManifest(serverDirAbs, projectRoot, agentsDirName),
    },
  }
}
