/**
 * OC-152 on LoopClaw: a browser that asks to pair is labelled with the place its address resolves to,
 * through the city lookup the start builds from `LOOPCLAW_GEOIP_DB`.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { parseAuthorizationPolicy } from '../src/authorization/policy.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { type CityLookup, loadCityLookup } from '../src/control-plane/geo-city.js'
import { PEER_ADDRESS_HEADER } from '../src/control-plane/trusted-proxy.js'
import { openBrowserAccess } from '../src/webchat/browser-access.js'

const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-browser-place-'))
  dirs.push(dir)
  return dir
}

describe('the place of a pairing browser', () => {
  it('labels the pairing with the city of the address it came from', async () => {
    const env = { LOOPCLAW_BROWSER_PAIRING: 'on', LOOPCLAW_STATE_DIR: stateDir(), LOOPCLAW_OWNERS: 'telegram:1' }
    const cityOf: CityLookup = (ip) => (ip === '203.0.113.9' ? 'Lisbon, Portugal' : undefined)
    const opened = openBrowserAccess(env, parseAuthorizationPolicy(env), { webchat: true, control: false }, cityOf)!

    const started = await opened.access.handle(
      new Request(`http://claw.test${opened.access.paths.pair}`, {
        method: 'POST',
        headers: { 'user-agent': FIREFOX, [PEER_ADDRESS_HEADER]: '203.0.113.9' },
      }),
    )
    const { code } = (await started!.json()) as { code: string }

    expect(opened.pairing!.approve(code)).toEqual({ ok: true, label: 'Firefox on Linux from Lisbon, Portugal' })
  })
})

describe('an MMDB city database', () => {
  it('refuses the start naming LOOPCLAW_GEOIP_DB when the file is missing', () => {
    const missing = join(stateDir(), 'GeoLite2-City.mmdb')

    expect(() => loadCityLookup(missing)).toThrow(LoopClawConfigError)
    expect(() => loadCityLookup(missing)).toThrow(/GeoLite2-City\.mmdb does not exist; download an MMDB city database/)
  })
})
