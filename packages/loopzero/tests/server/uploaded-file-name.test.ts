import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterAll, beforeAll, expect, it } from 'vitest'

import { parseRequestBody } from '../../src/server/body-parser.js'

const server = createServer((request, response) => {
  void parseRequestBody(request).then((body) => {
    response.end(JSON.stringify(body?.files.map((file) => file.filename)))
  })
})
beforeAll(() => new Promise<void>((done) => server.listen(0, '127.0.0.1', done)))
afterAll(() => server.close())

it('keeps the accents in the name of an uploaded file', async () => {
  const body = new FormData()
  body.append('file', new Blob(['May,412']), 'relatório de março.csv')
  const { port } = server.address() as AddressInfo
  const response = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body })
  expect(await response.json()).toEqual(['relatório de março.csv'])
})
