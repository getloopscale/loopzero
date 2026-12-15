import { createHmac } from 'node:crypto'

import { defineWebhook, dispatchWebhook, github } from 'loopzero/server/webhook'
import { describe, expect, it } from 'vitest'

import {
  createBoardEngine,
  createInMemoryBoardStore,
  createIntake,
  defineBoard,
  githubSource,
  intakeRoute,
} from '../src/index.js'

const secret = 'webhook-secret'

function setup() {
  const board = defineBoard({
    phases: [{ key: 'triage', nextPhases: ['build'] }, { key: 'urgent' }, { key: 'build' }],
  })
  const engine = createBoardEngine({ board, store: createInMemoryBoardStore() })
  const webhook = defineWebhook({
    verify: github({ secret }),
    handler: createIntake(engine, {
      source: githubSource,
      routes: [
        intakeRoute({
          on: ['issues.opened', 'issues.labeled'],
          when: ({ payload }) => payload.issue?.labels?.some(({ name }) => name === 'p0') ?? false,
          target: 'urgent',
        }),
        intakeRoute({ on: 'issues.opened', target: 'triage' }),
      ],
    }),
  })
  /** A delivery with the fields of GitHub's `issues` event, signed as GitHub signs it. */
  const deliver = (action: string, labels: string[] = [], key = secret, event = 'issues') => {
    const body = JSON.stringify({
      action,
      issue: {
        number: 7,
        title: 'Login fails',
        body: null,
        html_url: 'https://github.com/acme/app/issues/7',
        user: { login: 'ana' },
        labels: labels.map((name) => ({ name })),
      },
      repository: { full_name: 'acme/app' },
      sender: { login: 'ana' },
    })
    const signature = createHmac('sha256', key).update(body).digest('hex')
    const headers = {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': '72d3162e-cc78-11e3-81ab-4c9367dc0958',
      'x-hub-signature-256': `sha256=${signature}`,
    }
    const request = new Request('https://app.example/api/webhooks/github', {
      method: 'POST',
      headers,
      body,
    })
    return dispatchWebhook(webhook, request)
  }
  return { engine, deliver }
}

describe('a GitHub webhook', () => {
  it('opens a card for an issue in the phase its route says', async () => {
    const { engine, deliver } = setup()

    expect((await deliver('opened')).status).toBe(201)
    expect(await engine.listCards()).toMatchObject([
      {
        phase: 'triage',
        state: 'waiting',
        title: 'Login fails',
        url: 'https://github.com/acme/app/issues/7',
      },
    ])
    const urgent = setup()
    await urgent.deliver('opened', ['p0'])
    expect(await urgent.engine.listCards({ phase: 'urgent' })).toHaveLength(1)
  })

  it('opens one card however often the issue is delivered', async () => {
    const { engine, deliver } = setup()
    const answers = await Promise.all([deliver('opened'), deliver('opened')])
    const again = await deliver('opened')
    await deliver('labeled', ['p0'])

    expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([200, 201]))
    expect(await again.json()).toMatchObject({ created: false })
    expect(await engine.listCards()).toHaveLength(1)
  })

  it('opens none for what no route wants or nobody signed', async () => {
    const { engine, deliver } = setup()

    expect((await deliver('closed')).status).toBe(204)
    expect((await deliver('opened', [], secret, 'ping')).status).toBe(204)
    expect((await deliver('opened', [], 'another-secret')).status).toBe(401)
    expect(await engine.listCards()).toEqual([])
  })
})
