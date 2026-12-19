import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  GeneratedTypesError,
  writeGeneratedTypes,
} from '../../packages/loopzero/src/cli/generated-types.js'
import { loopZeroPluginAsync } from '../../packages/loopzero/src/vite-plugin/index.js'

let project: string

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'loopzero-generated-types-'))
})

afterEach(() => {
  rmSync(project, { recursive: true, force: true })
})

function read(rel: string): string {
  return readFileSync(join(project, rel), 'utf-8')
}

function writeProjectFile(rel: string, content: string): void {
  const full = join(project, rel)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content)
}

describe('writeGeneratedTypes', () => {
  it('writes stub declarations for a project with no server dir', async () => {
    const { written } = await writeGeneratedTypes({ projectRoot: project })

    expect([...written].sort((a, b) => a.localeCompare(b))).toEqual(
      ['actions.d.ts', 'agents.d.ts', 'client.d.ts'].map((name) =>
        join(project, 'node_modules', '.loopzero', name),
      ),
    )
    expect(read('node_modules/.loopzero/client.d.ts')).toContain(
      "declare module '@loopzero/client'",
    )
    expect(read('node_modules/.loopzero/client.d.ts')).toContain('No routes detected')
    expect(read('node_modules/.loopzero/actions.d.ts')).toContain(
      "declare module '@loopzero/actions'",
    )
    expect(read('node_modules/.loopzero/agents.d.ts')).toContain(
      "declare module '@loopzero/agents'",
    )
    expect(read('node_modules/.loopzero/agents.d.ts')).toContain('No agents detected')
  })

  it('types a project with one route under the default server dir', async () => {
    writeProjectFile('server/routes/users.ts', "export const GET = { policy: 'public' }\n")

    await writeGeneratedTypes({ projectRoot: project })

    const client = read('node_modules/.loopzero/client.d.ts')
    expect(client).toContain('users: {')
    expect(client).toContain("typeof import('../../server/routes/users').GET")
  })

  it('reads serverDir and agentsDir from loopzero.config.ts', async () => {
    writeProjectFile(
      'loopzero.config.ts',
      "export default { serverDir: 'src/server', agentsDir: 'src/server/agents' }\n",
    )
    writeProjectFile('src/server/routes/orders.ts', "export const POST = { policy: 'public' }\n")
    writeProjectFile(
      'src/server/actions/saveNote.ts',
      'export default defineAction({ input: z.object({}), handler: () => null })\n',
    )
    writeProjectFile(
      'src/server/agents/helper.ts',
      "export const policy = 'public'\nexport default defineAgent({})\n",
    )

    await writeGeneratedTypes({ projectRoot: project })

    expect(read('node_modules/.loopzero/client.d.ts')).toContain(
      "typeof import('../../src/server/routes/orders').POST",
    )
    expect(read('node_modules/.loopzero/actions.d.ts')).toContain('"saveNote"')
    expect(read('node_modules/.loopzero/agents.d.ts')).toContain("'helper': {")
  })

  it('writes the same bytes the Vite plugins write', async () => {
    writeProjectFile('server/routes/users.ts', "export const GET = { policy: 'public' }\n")

    await writeGeneratedTypes({ projectRoot: project })
    const fromCli = ['client.d.ts', 'actions.d.ts', 'agents.d.ts'].map((name) =>
      read(`node_modules/.loopzero/${name}`),
    )
    rmSync(join(project, 'node_modules', '.loopzero'), { recursive: true, force: true })

    const plugins = await loopZeroPluginAsync({ root: project })
    for (const name of [
      'loopzero:app-typed-client',
      'loopzero:actions-virtual-module',
      'loopzero:agents-typed-client',
    ]) {
      const plugin = plugins.find((candidate) => candidate.name === name)
      const hook = plugin?.configResolved as ((config: unknown) => unknown) | undefined
      await hook?.({})
    }
    const fromPlugins = ['client.d.ts', 'actions.d.ts', 'agents.d.ts'].map((name) =>
      existsSync(join(project, 'node_modules', '.loopzero', name))
        ? read(`node_modules/.loopzero/${name}`)
        : undefined,
    )

    expect(fromPlugins).toEqual(fromCli)
  })

  it('skips a declared service whose OpenAPI spec is unreachable, with a warning', async () => {
    writeProjectFile(
      'loopzero.config.ts',
      [
        'export default {',
        '  services: {',
        '    agent: {',
        "      runtime: 'python',",
        '      port: 8001,',
        "      proxy: '/api/agent',",
        "      dev: 'uvicorn main:app',",
        "      start: 'uvicorn main:app',",
        "      healthcheck: '/health',",
        "      openapi: 'http://127.0.0.1:1/openapi.json',",
        '    },',
        '  },',
        '}',
        '',
      ].join('\n'),
    )
    const warnings: string[] = []

    const { written } = await writeGeneratedTypes({
      projectRoot: project,
      warn: (message) => warnings.push(message),
    })

    expect(written).toHaveLength(3)
    expect(warnings.join('\n')).toContain('[agent] openapi fetch failed')
  })

  it('names every declaration it could not write', async () => {
    writeProjectFile('node_modules/.loopzero', 'a file where the output directory should be\n')

    const failure = await writeGeneratedTypes({ projectRoot: project }).catch((err: unknown) => err)

    expect(failure).toBeInstanceOf(GeneratedTypesError)
    const files = (failure as GeneratedTypesError).failures.map((entry) => entry.file)
    expect(files).toEqual(['client.d.ts', 'actions.d.ts', 'agents.d.ts'])
  })

  it('throws a typed error when the config cannot load', async () => {
    writeProjectFile('loopzero.config.ts', "throw new Error('broken config')\n")

    await expect(writeGeneratedTypes({ projectRoot: project })).rejects.toThrow(/broken config/)
  })
})
