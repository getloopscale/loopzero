import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type CityResponse, Reader } from 'mmdb-lib'
import { describe, expect, it } from 'vitest'

import {
  browserAccessAdminRoute,
  createBrowserAccess,
  createBrowserPairing,
  openBrowserSessionStore,
} from '../../src/browser-access/index.js'
import { createGeoLocator } from '../../src/geolocation/index.js'
import { buildCityDatabase, cityRecord } from '../geolocation/city-database.js'

const ORIGIN = 'https://panel.test'
const MASTER = 'master-token-value-0123456789abcdef'
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0'

/** Browser access whose pairing labels carry the place of the address in `x-test-peer`. */
function setup() {
  const sessions = openBrowserSessionStore({
    file: join(mkdtempSync(join(tmpdir(), 'access-place-')), 's.json'),
  })
  const locator = createGeoLocator({
    database: new Reader<CityResponse>(
      buildCityDatabase([
        {
          cidr: '203.0.113.0/24',
          record: cityRecord({ city: 'Lisbon', country: 'Portugal', countryCode: 'PT' }),
        },
      ]),
    ),
  })
  const access = createBrowserAccess({
    sessions,
    pairing: createBrowserPairing({ sessions }),
    placeOf: (request) => locator.describe(request.headers.get('x-test-peer') ?? undefined),
  })
  const admin = browserAccessAdminRoute(access, {
    path: '/admin/browsers',
    authorize: (request) => request.headers.get('authorization') === `Bearer ${MASTER}`,
  })
  return { access, admin }
}

async function pair(
  access: ReturnType<typeof setup>['access'],
  admin: ReturnType<typeof setup>['admin'],
  peer: string,
): Promise<{ approvedLabel: string; sessions: Array<{ label: string }> }> {
  const started = await access.handle(
    new Request(`${ORIGIN}/access/pair`, {
      method: 'POST',
      headers: { 'user-agent': FIREFOX, 'x-test-peer': peer },
    }),
  )
  const { code } = (await started!.json()) as { code: string }
  const cookie = (started!.headers.get('set-cookie') ?? '').split(';')[0]!
  const approved = await admin(
    new Request(`${ORIGIN}/admin/browsers/approve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${MASTER}` },
      body: JSON.stringify({ code }),
    }),
  )
  const { label } = (await approved!.json()) as { label: string }
  await access.handle(
    new Request(`${ORIGIN}/access/pair/claim`, { method: 'POST', headers: { cookie } }),
  )
  const listed = await admin(
    new Request(`${ORIGIN}/admin/browsers`, { headers: { authorization: `Bearer ${MASTER}` } }),
  )
  const { sessions } = (await listed!.json()) as { sessions: Array<{ label: string }> }
  return { approvedLabel: label, sessions }
}

describe('browser pairing with a place', () => {
  it('shows the city a paired browser connected from in the session list', async () => {
    const { access, admin } = setup()

    const { approvedLabel, sessions } = await pair(access, admin, '203.0.113.20')

    expect(approvedLabel).toBe('Firefox on Linux from Lisbon, Portugal')
    expect(sessions.map((session) => session.label)).toEqual([
      'Firefox on Linux from Lisbon, Portugal',
    ])
  })

  it('names a browser on a private network as on the local network', async () => {
    const { access, admin } = setup()

    const { sessions } = await pair(access, admin, '192.168.1.7')

    expect(sessions[0]?.label).toBe('Firefox on Linux from the local network')
  })

  it('leaves the label unplaced when the address is unknown', async () => {
    const { access, admin } = setup()

    const { sessions } = await pair(access, admin, '192.0.2.1')

    expect(sessions[0]?.label).toBe('Firefox on Linux')
  })
})
