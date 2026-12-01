/**
 * The `AGENT.md` manifest of an agent template (OC-130): YAML frontmatter that declares what the
 * template carries, and a Markdown body that becomes the new agent's `SOUL.md`.
 *
 * ```markdown
 * ---
 * schemaVersion: 1
 * name: incident-triage
 * version: 1.2.0
 * description: Triage incoming incidents
 * agent:
 *   id: triage
 *   name: Incident Triage
 *   model: openrouter/anthropic/claude-sonnet-4.5
 * files:
 *   - { source: workspace/USER.md, path: USER.md }
 * skills:
 *   - { path: skills/runbook }
 * plugins:
 *   - { path: plugins/pager }
 * mcpServers:
 *   github: { command: npx, args: [-y, github-mcp], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" } }
 * automations:
 *   - { id: morning, name: Morning sweep, schedule: { cron: "0 8 * * *", timezone: Europe/Lisbon }, message: "Sweep the queue" }
 * ---
 * You triage incidents...
 * ```
 *
 * A template never carries a credential: an MCP server's `env` and `headers` values must each be a
 * whole `${VAR}` reference, resolved on the host that runs the agent. Unknown keys are refused, so a
 * misspelt field is an error and not a silently ignored setting.
 */
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'

import { splitFrontmatter } from '../config/frontmatter.js'

import { AgentTemplateError } from './template-errors.js'

/** The manifest's file name, at the template's root. */
export const AGENT_TEMPLATE_MANIFEST = 'AGENT.md'

/** The one manifest schema this version reads. */
export const AGENT_TEMPLATE_SCHEMA_VERSION = 1

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/
const AGENT_ID = /^\w[\w-]{0,63}$/
const ENV_REFERENCE = /^\$\{[A-Za-z_]\w*\}$/
const SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/

const relativePath = z.string().trim().min(1, 'must not be empty').max(512)

const reference = z
  .string()
  .regex(ENV_REFERENCE, 'must be a whole ${VAR} reference: a template never carries a credential')

const stdioServer = z.strictObject({
  type: z.literal('stdio').optional(),
  command: z.string().trim().min(1),
  args: z.array(z.string()).max(64).optional(),
  env: z.record(z.string(), reference).optional(),
  requestTimeoutMs: z.number().int().min(1000).max(600_000).optional(),
})

const httpServer = z.strictObject({
  type: z.enum(['http', 'sse']).optional(),
  url: z.url({ protocol: /^https?$/ }),
  headers: z.record(z.string(), reference).optional(),
  requestTimeoutMs: z.number().int().min(1000).max(600_000).optional(),
})

const automation = z.strictObject({
  id: z.string().regex(SLUG, 'must be a lowercase slug'),
  name: z.string().trim().min(1).max(128),
  schedule: z.strictObject({
    cron: z.string().trim().min(1).max(128),
    timezone: z.string().trim().min(1).max(64).optional(),
  }),
  message: z.string().trim().min(1).max(8000),
  enabled: z.boolean().optional(),
})

const manifestSchema = z.strictObject({
  schemaVersion: z.literal(AGENT_TEMPLATE_SCHEMA_VERSION),
  name: z.string().regex(SLUG, 'must be a lowercase slug of letters, digits and hyphens'),
  version: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().min(1).max(1024).optional(),
  agent: z
    .strictObject({
      id: z.string().regex(AGENT_ID, 'must be letters, digits, "_" or "-", at most 64').optional(),
      name: z.string().trim().min(1).max(128).optional(),
      description: z.string().trim().min(1).max(1024).optional(),
      model: z.string().trim().min(1).max(256).optional(),
    })
    .optional(),
  files: z
    .array(z.strictObject({ source: relativePath, path: relativePath }))
    .max(4096)
    .optional(),
  skills: z
    .array(z.strictObject({ path: relativePath }))
    .max(256)
    .optional(),
  plugins: z
    .array(z.strictObject({ path: relativePath }))
    .max(64)
    .optional(),
  mcpServers: z
    .record(
      z.string().regex(SERVER_NAME, 'must be letters, digits, "_" or "-"'),
      z.union([stdioServer, httpServer]),
    )
    .optional(),
  automations: z.array(automation).max(64).optional(),
})

export type AgentTemplateManifest = z.infer<typeof manifestSchema>
export type AgentTemplateMcpServer = NonNullable<AgentTemplateManifest['mcpServers']>[string]
export type AgentTemplateAutomation = NonNullable<AgentTemplateManifest['automations']>[number]

/** The manifest and the instructions an `AGENT.md` holds. */
export interface ParsedAgentManifest {
  readonly manifest: AgentTemplateManifest
  /** The Markdown body, trimmed; written as the agent's `SOUL.md` when not empty. */
  readonly instructions: string
}

function fieldOf(path: readonly PropertyKey[]): string | undefined {
  return path.length === 0 ? undefined : path.map(String).join('.')
}

/** Parse the text of an `AGENT.md`. Every refusal is an {@link AgentTemplateError} naming the field. */
export function parseAgentManifest(text: string): ParsedAgentManifest {
  const split = splitFrontmatter(text)
  if (split === undefined) {
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      'the frontmatter opens with "---" and never closes',
    )
  }
  if (split.frontmatter.length === 0) {
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      'has no frontmatter; it must open with a "---" block holding schemaVersion and name',
    )
  }
  let raw: unknown
  try {
    raw = parseYaml(split.frontmatter.join('\n'), { uniqueKeys: true, maxAliasCount: 0 })
  } catch (error) {
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      `the frontmatter is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
      undefined,
      { cause: error },
    )
  }
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'schemaVersion' in raw &&
    raw.schemaVersion !== AGENT_TEMPLATE_SCHEMA_VERSION
  ) {
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      `schemaVersion ${JSON.stringify(raw.schemaVersion)} is not supported; this version reads ${String(AGENT_TEMPLATE_SCHEMA_VERSION)}`,
      'schemaVersion',
    )
  }
  const parsed = manifestSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      issue.message,
      fieldOf(issue.path),
    )
  }
  return { manifest: parsed.data, instructions: split.body.trim() }
}
