/**
 * The Web executor parses the body for `body` validation, and the handler still receives a Request
 * whose body it can read. A webhook handler verifies a signature over the raw payload, so the
 * original bytes must reach it unread, the way the Node executor already hands them over.
 */
import { describe, expect, it } from 'vitest'

import { route } from '../../packages/loopzero/src/server/define/index.js'
import { executeWebRequest } from '../../packages/loopzero/src/server/web-handler.js'

const RAW_JSON = '{ "id": 1,  "amount": 250 }'

function echoRawBody() {
  return route()
    .policy('public')
    .csrf(false)
    .handler(async ({ request, body }) => ({ raw: await request.text(), body }))
    .build()
}

function post(contentType: string, payload: string): Request {
  return new Request('http://localhost/webhook', {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: payload,
  })
}

describe('a POST handler reads the original request body', () => {
  it('returns_the_raw_json_text_and_the_parsed_body', async () => {
    const response = await executeWebRequest(post('application/json', RAW_JSON), {
      POST: echoRawBody(),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ raw: RAW_JSON, body: { id: 1, amount: 250 } })
  })

  it('returns_the_raw_text_of_a_text_plain_body', async () => {
    const response = await executeWebRequest(post('text/plain', 'hello'), { POST: echoRawBody() })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ raw: 'hello', body: 'hello' })
  })

  it('returns_the_raw_json_text_with_the_full_body_parser', async () => {
    const response = await executeWebRequest(
      post('application/json', RAW_JSON),
      { POST: echoRawBody() },
      { bodyParser: 'full' },
    )

    expect(response.status).toBe(200)
    expect(((await response.json()) as { raw: string }).raw).toBe(RAW_JSON)
  })
})
