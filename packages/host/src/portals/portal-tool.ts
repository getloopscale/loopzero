import type { CustomTool } from 'loopzero-sdk'

import { PortalError } from './errors.js'
import type { OpenPortalInput, PortalService } from './portal-service.js'

export interface PortalToolOptions {
  readonly service: PortalService
  /** What the description says may be opened, e.g. `loopback ports 5173, 3000-3010`. */
  readonly allowed?: string
}

type ToolInput = Record<string, unknown>

const answer = (value: Record<string, unknown>): string => JSON.stringify({ ok: true, ...value })

function optionalString(input: ToolInput, key: string): string | undefined {
  const value = input[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new PortalError('invalid_input', `${key} must be a string`)
  return value
}

function openInput(input: ToolInput): OpenPortalInput {
  const { port } = input
  if (port !== undefined && port !== null && typeof port !== 'number')
    throw new PortalError('invalid_input', 'port must be a number')
  const target = optionalString(input, 'target')
  const title = optionalString(input, 'title')
  const path = optionalString(input, 'path')
  return {
    ...(typeof port === 'number' ? { port } : {}),
    ...(target === undefined ? {} : { target }),
    ...(title === undefined ? {} : { title }),
    ...(path === undefined ? {} : { path }),
  }
}

/**
 * `portal`: open, list and close portals to the owner's dev servers. Give it to an owner-only agent;
 * the link `open` returns signs one browser in once. Refusals (`PortalError`) are answered to the
 * model as `{ ok: false, error, code }`; anything else propagates.
 */
export function createPortalTool(options: PortalToolOptions): CustomTool {
  const { service } = options
  return {
    name: 'portal',
    description:
      "Expose a dev server running on the owner's machine to the owner's browser through an authenticated portal. " +
      'Start the dev server yourself first (the portal never starts it) and keep it on loopback. ' +
      'action open with port (or target, a configured name) returns { url } for the owner to open: it signs one browser in once and expires in minutes; ' +
      'action list returns the open portals; action close with id closes one and ends its connections. ' +
      (options.allowed === undefined ? '' : `Allowed: ${options.allowed}. `) +
      'Returns JSON: { ok: true, ... } or { ok: false, error, code }.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'list', 'close'] },
        port: {
          type: 'integer',
          minimum: 1,
          maximum: 65535,
          description: 'The loopback port of the dev server (open).',
        },
        target: {
          type: 'string',
          description: 'A configured target name, instead of port (open).',
        },
        title: { type: 'string', description: 'A short name for the portal (open).' },
        path: {
          type: 'string',
          pattern: '^/',
          description: 'The path the link opens (open). Default /.',
        },
        id: { type: 'string', description: 'The portal id, such as p5173 (close).' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    handler: async (input: ToolInput) => {
      try {
        const action = input.action
        if (action === 'list') return answer({ portals: service.list() })
        if (action === 'open') return answer({ portal: await service.open(openInput(input)) })
        if (action === 'close') {
          const id = optionalString(input, 'id')
          if (id === undefined) throw new PortalError('invalid_input', 'close needs id')
          if (!(await service.close(id)))
            throw new PortalError(
              'unknown_portal',
              `no open portal has id ${JSON.stringify(id.slice(0, 40))}`,
            )
          return answer({ closed: id })
        }
        throw new PortalError('invalid_input', 'action must be open, list or close')
      } catch (error) {
        if (!(error instanceof PortalError)) throw error
        return JSON.stringify({ ok: false, error: error.message, code: error.code })
      }
    },
  }
}
