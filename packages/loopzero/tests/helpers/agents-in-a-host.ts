/**
 * What an app that serves its agents through one of the framework packages has to see, written once
 * and run against each framework. The model is an OpenAI-compatible server on loopback.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

export const PROJECT_ROOT = fileURLToPath(new URL('../fixtures/agents-in-a-host', import.meta.url))
export const PREFIX = '/ai'

/** Who the host says is asking: whoever the `x-user` header names. */
export const callerOf = (user: unknown): { id: string } | null =>
  typeof user === 'string' ? { id: user } : null

export interface Host {
  ask(path: string, init?: RequestInit): Promise<Response>
  close(): Promise<void>
}

const ANSWER = 'hello from the stub'

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
}

/** A host reached over a real socket. */
export async function hostOf(server: Server): Promise<Host> {
  const origin = await listen(server)
  return {
    ask: (path, init) => fetch(`${origin}${path}`, init),
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve()
        })
      }),
  }
}

function modelStub(): Server {
  const chunk = (delta: object, finish: string | null): string =>
    `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'stub', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  return createServer((req, res) => {
    req.resume().on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(
        `${chunk({ role: 'assistant', content: ANSWER }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`,
      )
    })
  })
}

const post = (headers: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ message: 'hi' }),
})

export function describeAgentsInAHost(framework: string, start: () => Promise<Host>): void {
  describe(`agents in ${framework}`, () => {
    const stub = modelStub()
    let host: Host

    beforeAll(async () => {
      vi.stubEnv('OPENAI_API_KEY', `sk-${'x'.repeat(20)}`)
      vi.stubEnv('OPENAI_API_BASE_URL', `${await listen(stub)}/v1`)
      host = await start()
    })
    afterAll(async () => {
      await host.close()
      stub.close()
      vi.unstubAllEnvs()
    })

    it(`${framework} app serves a scanned agent under its prefix with the strict csrf gate`, async () => {
      const refused = await host.ask(`${PREFIX}/greeter`, post({}))
      expect(refused.status).toBe(403)
      expect(await refused.json()).toMatchObject({ error: { code: 'CSRF_FAILED' } })

      const served = await host.ask(`${PREFIX}/greeter`, post({ 'x-loopzero-action': '1' }))
      expect(served.status).toBe(200)
      expect(served.headers.get('content-type')).toContain('text/event-stream')
      const stream = await served.text()
      expect(stream).toContain(ANSWER)
      expect(stream).toContain('[DONE]')
    })

    it("judges an agent's policy against the caller the host names", async () => {
      const ask = (user?: string): Promise<Response> =>
        host.ask(
          `${PREFIX}/payments`,
          post({ 'x-loopzero-action': '1', ...(user === undefined ? {} : { 'x-user': user }) }),
        )
      expect((await ask()).status).toBe(403)
      expect((await ask('bia')).status).toBe(403)
      const served = await ask('ana')
      expect(served.status).toBe(200)
      expect(await served.text()).toContain(ANSWER)
    })

    it('names the prefix in the agent card', async () => {
      const card = await host.ask('/.well-known/greeter/agent-card.json')
      expect(card.status).toBe(200)
      expect(JSON.stringify(await card.json())).toContain(`${PREFIX}/greeter`)
    })

    it('answers 404 under its prefix to an agent it does not have', async () => {
      const missing = await host.ask(`${PREFIX}/nobody`, post({ 'x-loopzero-action': '1' }))
      expect(missing.status).toBe(404)
      expect(await missing.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
    })
  })
}
