import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { type CityResponse, Reader } from 'mmdb-lib'
import { describe, expect, it } from 'vitest'

import {
  type CityDatabase,
  createGeoLocator,
  GeolocationError,
  openGeoLocator,
} from '../../src/geolocation/index.js'
import { buildCityDatabase, cityRecord } from './city-database.js'

const NETWORKS = [
  {
    cidr: '203.0.113.0/24',
    record: cityRecord({
      city: 'Lisbon',
      region: 'Lisbon',
      country: 'Portugal',
      countryCode: 'PT',
    }),
  },
  { cidr: '198.51.100.0/24', record: cityRecord({ country: 'France', countryCode: 'FR' }) },
  {
    cidr: '2001:db8::/32',
    record: cityRecord({ city: 'Berlin', country: 'Germany', countryCode: 'DE' }),
  },
]

function databaseFile(bytes: Buffer): string {
  const file = join(mkdtempSync(join(tmpdir(), 'geolocation-')), 'city.mmdb')
  writeFileSync(file, bytes)
  return file
}

/** The real reader over the generated database, counting the lookups that reach it. */
function countingDatabase(): { database: CityDatabase; lookups: () => number } {
  const reader = new Reader<CityResponse>(buildCityDatabase(NETWORKS))
  let lookups = 0
  const database: CityDatabase = {
    metadata: reader.metadata,
    get: (ip) => {
      lookups += 1
      return reader.get(ip)
    },
  }
  return { database, lookups: () => lookups }
}

describe('openGeoLocator', () => {
  it('places a public IPv4 address at its city from an MMDB file', () => {
    const locator = openGeoLocator({ databaseFile: databaseFile(buildCityDatabase(NETWORKS)) })

    const location = locator.locate('203.0.113.7')

    expect(location).toEqual({
      status: 'found',
      city: 'Lisbon',
      region: 'Lisbon',
      country: 'Portugal',
      countryCode: 'PT',
    })
  })

  it('places a public IPv6 address', () => {
    const locator = openGeoLocator({ databaseFile: databaseFile(buildCityDatabase(NETWORKS)) })

    expect(locator.describe('2001:db8:1::5')).toBe('Berlin, Germany')
  })

  it('reads an IPv4-mapped IPv6 address as the IPv4 address', () => {
    const locator = openGeoLocator({ databaseFile: databaseFile(buildCityDatabase(NETWORKS)) })

    expect(locator.describe('::ffff:203.0.113.9')).toBe('Lisbon, Portugal')
  })

  it('describes a country-only answer by the country', () => {
    const locator = openGeoLocator({ databaseFile: databaseFile(buildCityDatabase(NETWORKS)) })

    expect(locator.describe('198.51.100.1')).toBe('France')
  })

  it('answers not_found for a public address the database does not hold', () => {
    const locator = openGeoLocator({ databaseFile: databaseFile(buildCityDatabase(NETWORKS)) })

    expect(locator.locate('192.0.2.1')).toEqual({ status: 'not_found' })
    expect(locator.describe('192.0.2.1')).toBeUndefined()
  })

  it('refuses a missing database file with database_missing naming the file', () => {
    const missing = join(tmpdir(), 'no-such-dir-geolocation', 'city.mmdb')

    const open = () => openGeoLocator({ databaseFile: missing })

    expect(open).toThrow(GeolocationError)
    expect(open).toThrow(
      expect.objectContaining({ code: 'database_missing', databaseFile: missing }),
    )
    expect(open).toThrow(/does not exist/)
  })

  it('refuses a gzip-compressed database with database_malformed', () => {
    const file = databaseFile(gzipSync(buildCityDatabase(NETWORKS)))

    expect(() => openGeoLocator({ databaseFile: file })).toThrow(
      expect.objectContaining({
        code: 'database_malformed',
        message: expect.stringMatching(/gzip/),
      }),
    )
  })

  it('refuses a file that is not an MMDB database with database_malformed', () => {
    const file = databaseFile(Buffer.from('<html>not a database</html>'))

    expect(() => openGeoLocator({ databaseFile: file })).toThrow(
      expect.objectContaining({ code: 'database_malformed' }),
    )
  })

  it('refuses a directory in place of the file with database_unreadable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'geolocation-dir-'))

    expect(() => openGeoLocator({ databaseFile: dir })).toThrow(
      expect.objectContaining({ code: 'database_unreadable' }),
    )
  })
})

describe('createGeoLocator', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.1',
    '192.168.1.10',
    '100.64.0.9',
    '169.254.1.1',
    '::1',
    'fd00::1',
    'fe80::1%eth0',
    '::ffff:192.168.0.4',
  ])('answers %s as local without a lookup', (ip) => {
    const { database, lookups } = countingDatabase()
    const locator = createGeoLocator({ database })

    expect(locator.locate(ip)).toEqual({ status: 'local' })
    expect(locator.describe(ip)).toBe('the local network')
    expect(lookups()).toBe(0)
  })

  it.each([undefined, '', 'unknown', '999.1.1.1', 'example.com'])('answers %s as invalid', (ip) => {
    const { database, lookups } = countingDatabase()
    const locator = createGeoLocator({ database })

    expect(locator.locate(ip)).toEqual({ status: 'invalid' })
    expect(lookups()).toBe(0)
  })

  it('answers a repeated address from the cache', () => {
    const { database, lookups } = countingDatabase()
    const locator = createGeoLocator({ database })

    locator.locate('203.0.113.7')
    locator.locate('203.0.113.7')

    expect(lookups()).toBe(1)
  })

  it('evicts the least recently used address once the cache is full', () => {
    const { database, lookups } = countingDatabase()
    const locator = createGeoLocator({ database, cacheSize: 2 })
    locator.locate('203.0.113.1')
    locator.locate('203.0.113.2')
    locator.locate('203.0.113.1') // now the most recent

    locator.locate('203.0.113.3') // evicts .2
    locator.locate('203.0.113.1')
    locator.locate('203.0.113.2')

    expect(locator.cachedAddresses).toBe(2)
    expect(lookups()).toBe(4)
  })

  it('answers an IPv6 address as not_found against an IPv4-only database', () => {
    const { database, lookups } = countingDatabase()
    const ipv4Only: CityDatabase = { ...database, metadata: { ...database.metadata, ipVersion: 4 } }
    const locator = createGeoLocator({ database: ipv4Only })

    expect(locator.locate('2001:db8::1')).toEqual({ status: 'not_found' })
    expect(lookups()).toBe(0)
  })

  it.each([0, -1, 1.5])('refuses cacheSize %s with invalid_option', (cacheSize) => {
    const { database } = countingDatabase()

    expect(() => createGeoLocator({ database, cacheSize })).toThrow(
      expect.objectContaining({ code: 'invalid_option' }),
    )
  })
})
