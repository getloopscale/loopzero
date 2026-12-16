#!/usr/bin/env node
/**
 * Release step: write the version of `apps/loopcode/package.json` into `AGENT.version`, the literal
 * LoopCode prints in its banner and answers in the ACP handshake. `changeset version` bumps the
 * manifest and leaves the literal behind, and the 0.30.0 version commit failed CI on that.
 *
 * Usage: `node scripts/sync-loopcode-version.mjs [root]`
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? '.')
const manifest = join(root, 'apps/loopcode/package.json')
const source = join(root, 'apps/loopcode/packages/shared/src/agent.ts')
const { version } = JSON.parse(readFileSync(manifest, 'utf8'))
const text = readFileSync(source, 'utf8')
const literal = /^( {2}version: )'[^']*',$/m
if (!literal.test(text)) {
  console.error(`sync-loopcode-version: no \`version: '...'\` line in ${source}`)
  process.exit(1)
}
writeFileSync(source, text.replace(literal, `$1'${version}',`))
console.log(`sync-loopcode-version: AGENT.version is ${version}`)
