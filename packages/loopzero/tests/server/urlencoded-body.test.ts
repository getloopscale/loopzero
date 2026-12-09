import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { parseRequestBody, type ParsedBody } from '../../src/server/body-parser.js'

/**
 * A route on the Node server answered 415 to an `application/x-www-form-urlencoded` POST before
 * its handler ran. That is the body an HTML form sends by default and the one Slack posts a
 * button press in, so a Slack app's interactivity address could not be a LoopZero route.
 *
 * The raw bytes matter as much as the fields: Slack signs the body as it sent it, and the handler's
 * `Request` is rebuilt from `raw`, so a route can check that signature.
 */
describe('a form-encoded body on the Node server', () => {
  let server: Server
  let url: string
  let parsed: ParsedBody | Error

  beforeAll(async () => {
    server = createServer((req, res) => {
      parseRequestBody(req).then(
        (body) => {
          parsed = body
          res.end()
        },
        (error: unknown) => {
          parsed = error instanceof Error ? error : new Error(String(error))
          res.end()
        },
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  })

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
  })

  const post = (body: string, contentType = 'application/x-www-form-urlencoded') =>
    fetch(url, { method: 'POST', headers: { 'content-type': contentType }, body })

  it('reads its fields, and keeps the bytes as they arrived', async () => {
    const body = 'payload=%7B%22type%22%3A%22block_actions%22%7D&team=T1'
    await post(body)

    expect(parsed).toEqual({
      fields: { payload: '{"type":"block_actions"}', team: 'T1' },
      files: [],
      raw: body,
    })
  })

  it('keeps every value of a field that repeats', async () => {
    await post('tag=a&tag=b&name=Ada')

    expect(parsed).toMatchObject({ fields: { tag: ['a', 'b'], name: 'Ada' } })
  })

  it('reads a charset parameter on the content type the same way', async () => {
    await post('a=1', 'application/x-www-form-urlencoded; charset=utf-8')

    expect(parsed).toMatchObject({ fields: { a: '1' }, raw: 'a=1' })
  })

  it('still refuses a content type it has no reader for', async () => {
    await post('<a/>', 'application/xml')

    expect(parsed).toBeInstanceOf(Error)
    expect(String(parsed)).toContain('Unsupported Content-Type: application/xml')
  })
})
