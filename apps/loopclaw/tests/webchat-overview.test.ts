import { describe, expect, it } from 'vitest'

import { createWebchatRoutes } from '../src/webchat/routes.js'
import { WEBCHAT_OVERVIEW_PATH } from '../src/webchat/paths.js'
import { WEBCHAT_OVERVIEW } from '../web/overview.js'

const TOKEN = 'a'.repeat(40)

function routes() {
  return createWebchatRoutes({
    token: TOKEN,
    turnFor: () => {
      throw new Error('the overview never runs a turn')
    },
    assetsDir: new URL('./no-such-dir/', import.meta.url),
    overview: () => ({
      model: 'openrouter/anthropic/claude-sonnet-4.5',
      platforms: ['telegram', 'slack'],
      schedules: [{ id: 'j1', name: 'Morning brief', cron: '0 8 * * *', timezone: 'UTC' }],
    }),
  })
}

const get = (headers: Record<string, string> = {}): Request =>
  new Request(`http://127.0.0.1${WEBCHAT_OVERVIEW_PATH}`, { headers })

describe('the WebChat overview', () => {
  it('is read by the page from the path the server answers it on', () => {
    // `web/` cannot import `src/` (its own tsconfig), so this test is the tie between the two.
    expect(WEBCHAT_OVERVIEW).toBe(WEBCHAT_OVERVIEW_PATH)
  })

  it('answers the model, the platforms and the scheduled jobs to a request with the token', async () => {
    const response = await routes()(get({ authorization: `Bearer ${TOKEN}` }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      model: 'openrouter/anthropic/claude-sonnet-4.5',
      platforms: ['telegram', 'slack'],
      schedules: [{ id: 'j1', name: 'Morning brief', cron: '0 8 * * *', timezone: 'UTC' }],
    })
  })

  it('refuses a request with no token, and one with a wrong token, with 401 and no body', async () => {
    const attempts: Record<string, string>[] = [{}, { authorization: `Bearer ${'b'.repeat(40)}` }]
    for (const headers of attempts) {
      const response = await routes()(get(headers))
      expect(response.status).toBe(401)
      expect(await response.text()).toBe('')
    }
  })

  it('answers 405 to a method other than GET', async () => {
    const response = await routes()(
      new Request(`http://127.0.0.1${WEBCHAT_OVERVIEW_PATH}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
    )
    expect(response.status).toBe(405)
  })
})
