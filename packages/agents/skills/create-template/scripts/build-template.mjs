#!/usr/bin/env node
// Checks a Template proposal and writes it as an agent package directory, for review.
//
//   node build-template.mjs <proposal.json> --workspace <absolute-agent-workspace> --out <new-directory> [--json]
//
// The package holds `agent.json` (id, name, description, version, scope), `SOUL.md` and the files
// the proposal names, plus the avatar copied from the workspace. Nothing is installed or published:
// the person reviews the directory and installs it with their product's own command.

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative } from 'node:path'

const ID = /^[a-z][a-z0-9_]{0,63}$/
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const PATH = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/
const AVATAR = /^avatars\/[a-z0-9][a-z0-9._-]*\.(png|jpe?g|webp|gif|svg)$/i
const MAX_FILES = 32
const MAX_FILE_CHARS = 64 * 1024
const AVATAR_MAX_BYTES = 2 * 1024 * 1024
const RESERVED = new Set(['agent.json', 'claw.json', 'SOUL.md', 'USER.md', 'MEMORY.md'])
// Shapes of real credentials. A Template is handed to someone else, so one of these refuses it.
const CREDENTIALS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*["']?[a-z0-9_\-/+=]{16,}/i,
]

function fail(message, code = 1) {
  process.stderr.write(`build-template: ${message}\n`)
  process.exit(code)
}

function parseArgs(argv) {
  const options = { proposal: undefined, workspace: undefined, out: undefined, json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') options.json = true
    else if (arg === '--workspace' || arg === '--out') {
      options[arg.slice(2)] = argv[index + 1]
      index += 1
    } else if (options.proposal === undefined) options.proposal = arg
    else fail(`unexpected argument ${JSON.stringify(arg)}`, 2)
  }
  if (!options.proposal || !options.workspace || !options.out) {
    fail(
      'usage: build-template.mjs <proposal.json> --workspace <absolute-agent-workspace> --out <new-directory> [--json]',
      2,
    )
  }
  if (!isAbsolute(options.workspace)) fail('--workspace must be an absolute path', 2)
  return options
}

function text(value, field, max) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    fail(`${field} must be a nonempty string of at most ${max} characters`)
  }
  return value
}

function assertNoCredential(content, where) {
  if (CREDENTIALS.some((pattern) => pattern.test(content))) {
    fail(`${where} holds something shaped like a credential; a Template must not carry one`)
  }
}

/** Refuses a files list that is too long, has a malformed entry, a traversing, reserved or repeated path. */
function checkFiles(files) {
  if (!Array.isArray(files) || files.length > MAX_FILES)
    fail(`files must be a list of at most ${MAX_FILES} entries`)
  const seen = new Set()
  for (const [index, file] of files.entries()) {
    if (
      typeof file !== 'object' ||
      file === null ||
      Object.keys(file).some((key) => key !== 'path' && key !== 'content')
    ) {
      fail(`files[${index}] must have exactly a path and a content`)
    }
    if (
      typeof file.path !== 'string' ||
      !PATH.test(file.path) ||
      file.path.split('/').some((part) => part === '..' || part === '.')
    ) {
      fail(`files[${index}].path must be a relative path without traversal`)
    }
    if (RESERVED.has(file.path) || seen.has(file.path.toLowerCase()))
      fail(`files[${index}].path ${file.path} is reserved or repeated`)
    seen.add(file.path.toLowerCase())
    text(file.content, `files[${index}].content`, MAX_FILE_CHARS)
  }
}

function readProposal(path) {
  let value
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    fail(`the proposal is not readable JSON: ${error.message}`)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail('the proposal must be a JSON object')
  const allowed = ['name', 'description', 'version', 'avatar', 'scope', 'soul', 'files']
  const extra = Object.keys(value).find((key) => !allowed.includes(key))
  if (extra !== undefined) fail(`the proposal has an unknown field ${JSON.stringify(extra)}`)
  const name = text(value.name, 'name', 64)
  if (!ID.test(name))
    fail(
      'name must start with a lowercase letter and hold only lowercase letters, digits and underscores',
    )
  const version = text(value.version, 'version', 64)
  if (!SEMVER.test(version)) fail('version must be an exact semver such as 0.1.0')
  const scope = value.scope
  if (typeof scope !== 'object' || scope === null)
    fail('scope must be an object with input, job, output and authority')
  const scopeKeys = ['input', 'job', 'output', 'authority']
  if (Object.keys(scope).some((key) => !scopeKeys.includes(key)))
    fail('scope accepts only input, job, output and authority')
  for (const key of scopeKeys) text(scope[key], `scope.${key}`, 600)
  const files = value.files ?? []
  checkFiles(files)
  if (
    value.avatar !== undefined &&
    (typeof value.avatar !== 'string' || !AVATAR.test(value.avatar))
  ) {
    fail('avatar must be the inventory avatar path, an image under avatars/')
  }
  return {
    name,
    description: text(value.description, 'description', 300),
    version,
    scope,
    soul: text(value.soul, 'soul', MAX_FILE_CHARS),
    files,
    avatar: value.avatar,
  }
}

const options = parseArgs(process.argv.slice(2))
const proposal = readProposal(options.proposal)
const workspace = realpathSync(options.workspace)
for (const [where, content] of [
  ['description', proposal.description],
  ['soul', proposal.soul],
  ...Object.entries(proposal.scope).map(([key, value]) => [`scope.${key}`, value]),
  ...proposal.files.map((file) => [file.path, file.content]),
]) {
  assertNoCredential(content, where)
}
let avatarSource
if (proposal.avatar !== undefined) {
  avatarSource = join(workspace, proposal.avatar)
  const rel = relative(workspace, avatarSource)
  if (rel.startsWith('..') || !existsSync(avatarSource))
    fail('the avatar is not a file in the workspace')
  const stat = lstatSync(avatarSource)
  if (!stat.isFile() || stat.size > AVATAR_MAX_BYTES)
    fail('the avatar must be a regular file of at most 2 MiB')
}

const out = options.out
if (existsSync(out) && readdirSync(out).length > 0) fail('--out must be a new or empty directory')
mkdirSync(out, { recursive: true })
const manifest = {
  id: proposal.name,
  name: proposal.name,
  description: proposal.description,
  version: proposal.version,
  scope: proposal.scope,
}
writeFileSync(join(out, 'agent.json'), `${JSON.stringify(manifest, null, 2)}\n`)
const scopeSection = [
  '## Scope',
  '',
  `- Input: ${proposal.scope.input}`,
  `- Job: ${proposal.scope.job}`,
  `- Output: ${proposal.scope.output}`,
  `- Authority: ${proposal.scope.authority}`,
].join('\n')
writeFileSync(join(out, 'SOUL.md'), `${proposal.soul.trim()}\n\n${scopeSection}\n`)
for (const file of proposal.files) {
  const target = join(out, file.path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, file.content)
}
if (avatarSource !== undefined) {
  mkdirSync(join(out, 'avatars'), { recursive: true })
  copyFileSync(avatarSource, join(out, proposal.avatar))
}

const written = [
  'agent.json',
  'SOUL.md',
  ...proposal.files.map((file) => file.path),
  ...(proposal.avatar === undefined ? [] : [proposal.avatar]),
]
if (options.json)
  process.stdout.write(`${JSON.stringify({ id: proposal.name, out, files: written })}\n`)
else
  process.stdout.write(
    `Template ${proposal.name} ${proposal.version} written to ${out} (${written.length} files)\n`,
  )
