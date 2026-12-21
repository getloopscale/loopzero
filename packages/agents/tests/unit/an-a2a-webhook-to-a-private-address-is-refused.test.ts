import { describe, expect, it } from 'vitest'

import { webhookRefusal } from '../../src/a2a/a2a-server.js'

describe('which webhooks an A2A server delivers push notifications to', () => {
  it.each([
    ['http://example.com/hook', /https/],
    ['https://127.0.0.1/hook', /not a public address/],
    ['https://10.1.2.3/hook', /not a public address/],
    ['https://169.254.169.254/latest', /not a public address/],
    ['https://192.168.0.10/hook', /not a public address/],
    ['https://[::1]/hook', /not a public address/],
    ['https://[::ffff:127.0.0.1]/hook', /not a public address/],
    ['https://[fd00::1]/hook', /not a public address/],
    ['not a url', /not a URL/],
  ])('refuses %s', async (url, reason) => {
    expect(await webhookRefusal(url, false)).toMatch(reason)
  })

  it('delivers to a public address over https', async () => {
    expect(await webhookRefusal('https://93.184.215.14/hook', false)).toBeNull()
  })

  it('delivers to loopback over http when private networks are allowed', async () => {
    expect(await webhookRefusal('http://127.0.0.1:9000/hook', true)).toBeNull()
  })

  it('refuses a scheme other than http when private networks are allowed', async () => {
    expect(await webhookRefusal('file:///etc/passwd', true)).toMatch(/not http/)
  })
})
