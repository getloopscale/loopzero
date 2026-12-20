#!/usr/bin/env node
// What an agent could carry into a Template, in one call, and a fresh private draft to write into.
//
//   node inventory.mjs <absolute-agent-workspace> --agent <agent-id> [--draft <draftId>] --json
//
// Reads the workspace only: the persona files a Template may carry, the ones that describe the
// current owner and never travel, the workspace skills, and the avatar `IDENTITY.md` names. Starts
// a new draft under `<workspace>/.loopzero/template-drafts/<draftId>/` unless `--draft` names one
// this command started earlier.

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

const DRAFT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const AVATAR_MAX_BYTES = 2 * 1024 * 1024
const AVATAR_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg)$/i
// Startup files a Template may carry. USER.md and MEMORY.md describe the current owner.
const PORTABLE_FILES = [
  'SOUL.md',
  'AGENTS.md',
  'IDENTITY.md',
  'TOOLS.md',
  'HEARTBEAT.md',
  'BOOTSTRAP.md',
  'STANDING-ORDERS.md',
]
const PRIVATE_FILES = ['USER.md', 'MEMORY.md']

function usage(message) {
  process.stderr.write(
    `inventory: ${message}\nusage: node inventory.mjs <absolute-agent-workspace> --agent <agent-id> [--draft <draftId>] --json\n`,
  )
  process.exit(2)
}

function parseArgs(argv) {
  const options = { workspace: undefined, agent: undefined, draft: undefined }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') continue
    if (arg === '--agent' || arg === '--draft') {
      const value = argv[index + 1]
      if (!value) usage(`${arg} needs a value`)
      options[arg.slice(2)] = value
      index += 1
    } else if (options.workspace === undefined) options.workspace = arg
    else usage(`unexpected argument ${JSON.stringify(arg)}`)
  }
  if (!options.workspace || !isAbsolute(options.workspace))
    usage('the workspace must be an absolute path')
  if (!options.agent || !AGENT_ID.test(options.agent)) usage('--agent must be the agent id')
  if (options.draft !== undefined && !DRAFT_ID.test(options.draft))
    usage('--draft must be a draft id this command printed')
  return options
}

function within(root, path) {
  const rel = relative(root, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** `name: value` from a SKILL.md frontmatter, or undefined. */
function frontmatterValue(text, key) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (match === null) return undefined
  const line = match[1].split(/\r?\n/).find((entry) => entry.startsWith(`${key}:`))
  if (line === undefined) return undefined
  const value = line.slice(key.length + 1).trim()
  return value.replace(/^["']|["']$/g, '')
}

const options = parseArgs(process.argv.slice(2))
if (!existsSync(options.workspace)) usage('the workspace does not exist')
const workspace = realpathSync(options.workspace)
const warnings = []

const portableFiles = []
for (const name of PORTABLE_FILES) {
  const path = join(workspace, name)
  if (!existsSync(path)) continue
  const stat = lstatSync(path)
  if (!stat.isFile()) {
    warnings.push(`${name} is not a regular file and was not read`)
    continue
  }
  portableFiles.push({ path: name, bytes: stat.size })
}
const privateFiles = PRIVATE_FILES.filter((name) => existsSync(join(workspace, name)))

const skills = []
const skillsDir = join(workspace, 'skills')
if (existsSync(skillsDir)) {
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const file = join(skillsDir, entry.name, 'SKILL.md')
    if (!existsSync(file)) continue
    try {
      const text = readFileSync(file, 'utf8')
      skills.push({
        name: frontmatterValue(text, 'name') ?? entry.name,
        description: frontmatterValue(text, 'description') ?? '',
        path: `skills/${entry.name}`,
      })
    } catch (error) {
      warnings.push(`skills/${entry.name}/SKILL.md could not be read: ${error.message}`)
    }
  }
}

let avatar
const identity = join(workspace, 'IDENTITY.md')
if (existsSync(identity)) {
  const line = readFileSync(identity, 'utf8')
    .split(/\r?\n/)
    // `Avatar: path`, also as a list item or in bold: `- **Avatar:** path`.
    .find((entry) =>
      entry
        .replace(/[\s*-]/g, '')
        .toLowerCase()
        .startsWith('avatar:'),
    )
  const value = line?.slice(line.indexOf(':') + 1).trim()
  if (value) {
    const path = join(workspace, value)
    if (!within(workspace, path) || !AVATAR_EXTENSIONS.test(value) || !existsSync(path)) {
      warnings.push('the avatar IDENTITY.md names is not an image file inside the workspace')
    } else if (lstatSync(path).size > AVATAR_MAX_BYTES) {
      warnings.push('the avatar is larger than 2 MiB and cannot travel with a Template')
    } else {
      avatar = relative(workspace, path).split(sep).join('/')
    }
  }
}

const draftId = options.draft ?? globalThis.crypto.randomUUID()
const draftDir = join(workspace, '.loopzero', 'template-drafts', draftId)
if (options.draft !== undefined && !existsSync(draftDir))
  usage('no draft with that id was started in this workspace')
mkdirSync(draftDir, { recursive: true, mode: 0o700 })

process.stdout.write(
  `${JSON.stringify(
    {
      agentId: options.agent,
      draftId,
      draftPath: join(draftDir, 'proposal.json'),
      packagePath: join(draftDir, 'package'),
      portableFiles,
      privateFiles,
      skills,
      ...(avatar === undefined ? {} : { avatar }),
      warnings,
    },
    null,
    2,
  )}\n`,
)
