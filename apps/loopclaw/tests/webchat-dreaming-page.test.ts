// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * The Dreaming page on an instance that does not dream. Seen on 2026-12-30: two alerts that read
 * "admin HTTP RPC method is not supported", where the page has a sentence that says how to turn it on.
 */

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
  sessionStorage.clear()
  history.replaceState(null, '', '/')
})

/** The admin RPC of an instance that serves `methods` and refuses the rest, as `loopzero-host` answers them. */
function adminRpc(methods: readonly string[], payloads: Readonly<Record<string, unknown>> = {}) {
  const called: string[] = []
  const routes = async (request: Request): Promise<Response | undefined> => {
    if (new URL(request.url).pathname !== '/api/v1/admin/rpc') return undefined
    const { method } = (await request.json()) as { method: string }
    called.push(method)
    if (method === 'commands.list') return Response.json({ id: '1', ok: true, payload: { methods } })
    if (methods.includes(method)) return Response.json({ id: '1', ok: true, payload: payloads[method] })
    const message = `admin HTTP RPC method is not supported: ${method}`
    return Response.json({ id: '1', ok: false, error: { code: 'INVALID_REQUEST', message } }, { status: 400 })
  }
  return { routes, called }
}

async function openDreaming(routes: (request: Request) => Promise<Response | undefined>) {
  sessionStorage.setItem('loopclaw.operator.token', 'c'.repeat(40))
  page = await mountWebchat({ routes, url: '/webchat#dreaming', until: 'page' })
  return page.container
}

describe('the Dreaming page', () => {
  it('says how to turn dreaming on when the instance does not serve it', async () => {
    const server = adminRpc(['commands.list', 'health'])

    const container = await openDreaming(server.routes)

    await vi.waitFor(() => expect(container.textContent).toContain('LOOPCLAW_MEMORY'))
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(server.called).not.toContain('dreaming.status')
  })

  it('shows the schedule when the instance serves it', async () => {
    const server = adminRpc(['commands.list', 'dreaming.status', 'doctor.memory.dreamDiary'], {
      'dreaming.status': { enabled: true, schedule: '0 3 * * *', running: false, model: true, recentRuns: [] },
      'doctor.memory.dreamDiary': { entries: [] },
    })

    const container = await openDreaming(server.routes)

    await vi.waitFor(() => expect(container.textContent).toContain('0 3 * * *'))
  })
})
