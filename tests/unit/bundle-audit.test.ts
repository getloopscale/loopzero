import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const LLM_PROVIDER_BLOCKLIST = [
  'openai',
  '@anthropic-ai',
  'langchain',
  '@langchain',
  'llamaindex',
  '@ai-sdk',
  'cohere',
  '@google/generative-ai',
  'groq-sdk',
  '@mistralai',
]

function getPackageDeps(pkgPath: string): { deps: string[]; peerDeps: string[] } {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
  return {
    deps: Object.keys(pkg.dependencies ?? {}),
    peerDeps: Object.keys(pkg.peerDependencies ?? {}),
  }
}

function findLLMDeps(depNames: string[]): string[] {
  return depNames.filter(dep =>
    LLM_PROVIDER_BLOCKLIST.some(blocked => dep.startsWith(blocked))
  )
}

describe('Bundle Audit: zero LLM dependencies', () => {
  const loopZeroPkgPath = resolve(__dirname, '../../packages/loopzero/package.json')
  const createLoopZeroPkgPath = resolve(__dirname, '../../packages/create-loopzero/package.json')

  it('blocklist should be comprehensive (8+ providers)', () => {
    expect(LLM_PROVIDER_BLOCKLIST.length).toBeGreaterThanOrEqual(8)
  })

  it('loopzero should have zero LLM providers in dependencies', () => {
    const { deps } = getPackageDeps(loopZeroPkgPath)
    const found = findLLMDeps(deps)
    expect(found, `Found LLM deps: ${found.join(', ')}`).toHaveLength(0)
  })

  it('loopzero should have zero LLM providers in peerDependencies', () => {
    const { peerDeps } = getPackageDeps(loopZeroPkgPath)
    const found = findLLMDeps(peerDeps)
    expect(found, `Found LLM peer deps: ${found.join(', ')}`).toHaveLength(0)
  })

  it('create-loopzero should have zero LLM providers in dependencies', () => {
    const { deps } = getPackageDeps(createLoopZeroPkgPath)
    const found = findLLMDeps(deps)
    expect(found, `Found LLM deps: ${found.join(', ')}`).toHaveLength(0)
  })
})
