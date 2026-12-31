import { beforeEach, expect, it, vi } from 'vitest'

import {
  type BrowserApprovalRules,
  type BrowserApprovals,
  type BrowserApprovalsOptions,
  createBrowserApprovals,
} from '../../src/browser-approvals/index.js'
import type { BrowserRequest, HeldBrowserRequest } from '../../src/browser/index.js'

let approvals: BrowserApprovals
let personDrives: boolean
let kept: BrowserApprovalRules
let gate: Awaited<ReturnType<BrowserApprovals['gateOptions']>>
let sent: string[]
let dropped: string[]

async function open(more: Partial<BrowserApprovalsOptions> = {}) {
  approvals = createBrowserApprovals({
    rules: {
      read: () => Promise.resolve(kept),
      write: (rules) => {
        kept = rules
        return Promise.resolve()
      },
    },
    personDrives: () => personDrives,
    ...more,
  })
  gate = await approvals.gateOptions()
}

/** What the gate below the page does with a request: it holds it, or it goes. */
function page(
  method: string,
  path: string,
  body?: string,
  resourceType = 'Document',
): 'held' | 'went' {
  const url = `https://shop.example${path}`
  const asked: BrowserRequest = {
    url,
    method,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    ...(body === undefined ? {} : { body }),
    hasBody: body !== undefined,
    resourceType,
    targetId: 'tab',
    pageUrl: 'https://shop.example/',
  }
  if (gate.holds?.(asked) !== true) return 'went'
  const held: HeldBrowserRequest = {
    ...asked,
    send: () => {
      sent.push(`${method} ${path}`)
      return Promise.resolve({ sent: true, status: 201 })
    },
    drop: () => {
      dropped.push(`${method} ${path}`)
      return Promise.resolve()
    },
  }
  gate.onRequest(held)
  return 'held'
}

beforeEach(async () => {
  personDrives = false
  kept = { allow: [], live: [] }
  sent = []
  dropped = []
  await open()
})

const waiting = () => approvals.requests()
const answer = (send: boolean, always = false) =>
  approvals.answer(waiting()[0]?.id ?? '', { send, always })

it('sends what the owner approved, once, and tells the bot', async () => {
  approvals.beforeTool({})
  page('POST', '/orders', 'item=3&note=two+words')
  const told = approvals.afterTool()

  const [request] = waiting()
  expect(request?.content).toContain('item: 3\nnote: two words')
  expect(sent).toEqual([])

  const both = await Promise.all([answer(true), answer(true)])
  expect(both.filter(Boolean)).toHaveLength(1)
  expect(sent).toEqual(['POST /orders'])
  expect(await told).toEqual([expect.stringContaining('answered 201')])
  expect(waiting()).toEqual([])
})

it('drops what the owner refused, and does not ask again when the bot insists', async () => {
  approvals.beforeTool({})
  page('POST', '/orders', 'item=3')
  const told = approvals.afterTool()
  await answer(false)
  expect(await told).toEqual([expect.stringContaining('the owner said no')])

  approvals.beforeTool({})
  page('POST', '/orders', 'item=3')
  expect(waiting()).toEqual([])
  expect(await approvals.afterTool()).toEqual([expect.stringContaining('already said no')])
  expect(sent).toEqual([])
  expect(dropped).toHaveLength(2)
})

it('tells the bot what the owner decided before its click was over', async () => {
  approvals.beforeTool({})
  page('POST', '/orders', 'item=3')
  await answer(true)
  expect(await approvals.afterTool()).toEqual([expect.stringContaining('the owner approved it')])
  approvals.beforeTool({})
  expect(await approvals.afterTool()).toEqual([])
})

it('asks again for something refused when a new turn wants it', async () => {
  approvals.beforeTool({})
  page('POST', '/orders', 'item=3')
  await answer(false)
  approvals.newTurn()
  approvals.beforeTool({})
  page('POST', '/orders', 'item=3')
  expect(waiting()).toHaveLength(1)
})

it('asks once for a request the page makes twice', () => {
  approvals.beforeTool({})
  page('POST', '/orders', 'item=3')
  page('POST', '/orders', 'item=3')
  expect(waiting()).toHaveLength(1)
  expect(dropped).toHaveLength(1)
})

it('drops what a page sends by itself, until the owner always allows it', async () => {
  page('POST', '/beacon')
  page('POST', '/beacon')
  expect(waiting()).toEqual([])
  expect(dropped).toHaveLength(2)
  const what = 'POST shop.example/beacon'
  expect(approvals.stopped()).toEqual([{ what, times: 2 }])

  await approvals.allow(what)
  expect(page('POST', '/beacon')).toBe('went')
  expect(page('POST', '/orders')).toBe('held')
  expect(kept.allow).toEqual([what])

  await approvals.askAgain(what)
  expect(page('POST', '/beacon')).toBe('held')
})

it('leaves the person alone while they drive', () => {
  personDrives = true
  expect(page('POST', '/login')).toBe('went')
})

it('lets nothing wait for a browser that is gone', async () => {
  let gone: (() => void) | undefined
  const exited = new Promise<void>((resolve) => {
    gone = resolve
  })
  approvals.attach({ setLiveHosts: () => Promise.resolve(), exited })
  approvals.beforeTool({})
  page('POST', '/orders')
  const told = approvals.afterTool()
  gone?.()
  expect(await told).toEqual([expect.stringContaining('the browser closed')])
  expect(waiting()).toEqual([])
})

it('refuses an address that is not of the web', () => {
  const problem = (url: string) => approvals.beforeTool({ url })
  expect(problem('file:///etc/passwd')).toBeDefined()
  expect(problem('data:text/html,<form method="post">')).toBeDefined()
  expect(problem('chrome://settings')).toBeDefined()
  expect(problem('https://shop.example')).toBeUndefined()
})

it('drops the measurements a page sends about itself, without asking the owner', () => {
  approvals.beforeTool({})
  expect(page('POST', '/stats', '{"heap":0.3}', 'Ping')).toBe('held')
  expect(waiting()).toEqual([])
  expect(sent).toEqual([])
  expect(dropped).toEqual(['POST /stats'])
})

it('drops the measurements Cloudflare adds to a page, however they are sent', () => {
  approvals.beforeTool({})
  expect(page('POST', '/cdn-cgi/rum', '{"eventType":1}', 'XHR')).toBe('held')
  expect(waiting()).toEqual([])
  expect(dropped).toEqual(['POST /cdn-cgi/rum'])
})

it('records the request without its body, and sends nothing that was answered elsewhere', async () => {
  const recorded: unknown[] = []
  await open({
    record: (request) => {
      recorded.push(request)
      return Promise.resolve({ settle: () => Promise.resolve(false) })
    },
  })
  approvals.beforeTool({})
  page('POST', '/orders', 'card=4111')
  expect(JSON.stringify(recorded)).toContain('POST shop.example/orders')
  expect(JSON.stringify(recorded)).not.toContain('4111')
  expect(await answer(true)).toBe(false)
  expect(sent).toEqual([])
})

it('drops a request it could not record, and tells the agent', async () => {
  const onError = vi.fn()
  await open({ record: () => Promise.reject(new Error('disk full')), onError })
  approvals.beforeTool({})
  page('POST', '/orders')
  expect(await approvals.afterTool()).toEqual([expect.stringContaining('could not ask the owner')])
  expect(waiting()).toEqual([])
  expect(dropped).toEqual(['POST /orders'])
  expect(onError).toHaveBeenCalledOnce()
})

it('opens live connections of a host that was allowed, in the gate that is up', async () => {
  const hosts: (readonly string[])[] = []
  approvals.attach({
    setLiveHosts: (now) => {
      hosts.push(now)
      return Promise.resolve()
    },
    exited: new Promise(() => undefined),
  })
  gate.onLiveBlocked?.({ host: 'chat.example', targetId: 'tab', pageUrl: 'https://chat.example/' })
  expect(approvals.stopped()).toEqual([{ what: 'LIVE chat.example', times: 1 }])
  await approvals.allow('LIVE chat.example')
  expect(hosts).toEqual([['chat.example']])
  expect(kept).toEqual({ allow: [], live: ['chat.example'] })
  expect(approvals.stopped()).toEqual([])
})
