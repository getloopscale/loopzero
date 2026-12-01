/* eslint-disable security/detect-non-literal-fs-filename --
 * The one file read is the database path the locator's owner passed, never a value from a request.
 */
import { readFileSync } from 'node:fs'

import { type CityResponse, Reader } from 'mmdb-lib'

import { GeolocationError } from './errors.js'
import { isLocalAddress, normalizeAddress } from './local-address.js'

/**
 * What a city database is read through: the part of `mmdb-lib`'s `Reader<CityResponse>` a lookup
 * uses. A test can hand `createGeoLocator` its own reader over a generated database.
 */
export type CityDatabase = Pick<Reader<CityResponse>, 'get' | 'metadata'>

/** A coarse place, in English, with whatever parts the database holds for the address. */
export interface ClientPlace {
  readonly city?: string
  readonly region?: string
  readonly country?: string
  /** ISO 3166-1 alpha-2, e.g. `PT`. */
  readonly countryCode?: string
}

/**
 * Where an address is, as far as the database says:
 * - `found`: the database places it;
 * - `local`: loopback, private, carrier-grade NAT or link-local, answered without a lookup;
 * - `not_found`: a public address the database does not place;
 * - `invalid`: not an IP address (or none was given).
 */
export type ClientLocation =
  | ({ readonly status: 'found' } & ClientPlace)
  | { readonly status: 'local' }
  | { readonly status: 'not_found' }
  | { readonly status: 'invalid' }

export interface GeoLocator {
  /** Where `ip` is. Repeated addresses are answered from an LRU cache of `cacheSize` entries. */
  locate(ip: string | undefined): ClientLocation
  /** `locate` as one short line for a list (`Lisbon, Portugal`, `the local network`), or `undefined`. */
  describe(ip: string | undefined): string | undefined
  /** How many addresses the cache holds now. */
  readonly cachedAddresses: number
}

export interface GeoLocatorOptions {
  readonly database: CityDatabase
  /** How many distinct addresses to remember. Default 1000; must be a positive integer. */
  readonly cacheSize?: number
}

export interface OpenGeoLocatorOptions {
  /**
   * An MMDB city database on this host, already uncompressed: MaxMind GeoLite2 City
   * (`GeoLite2-City.mmdb`, MaxMind's EULA, attribution required) or DB-IP City Lite
   * (`dbip-city-lite-YYYY-MM.mmdb`, CC BY 4.0, attribution required). Read once, synchronously.
   */
  readonly databaseFile: string
  readonly cacheSize?: number
}

const DEFAULT_CACHE_SIZE = 1000
const GZIP_MAGIC = [0x1f, 0x8b] as const

/** The English name of a database record, when it has a non-empty one. */
function englishName(names: { readonly en?: string } | undefined): string | undefined {
  const value = names?.en?.trim()
  return value === undefined || value === '' ? undefined : value
}

function placeOf(record: CityResponse | null): ClientPlace | undefined {
  if (record === null) return undefined
  const city = englishName(record.city?.names)
  const region = englishName(record.subdivisions?.[0]?.names)
  const country = englishName(record.country?.names)
  const countryCode = record.country?.iso_code
  const place: ClientPlace = {
    ...(city === undefined ? {} : { city }),
    ...(region === undefined ? {} : { region }),
    ...(country === undefined ? {} : { country }),
    ...(countryCode === undefined || countryCode === '' ? {} : { countryCode }),
  }
  return Object.keys(place).length === 0 ? undefined : place
}

/** `Lisbon, Portugal`, `Portugal`, `the local network`, or `undefined` when nothing is known. */
export function describeLocation(location: ClientLocation): string | undefined {
  if (location.status === 'local') return 'the local network'
  if (location.status !== 'found') return undefined
  const parts = [location.city ?? location.region, location.country ?? location.countryCode]
  const named = parts.filter((part): part is string => part !== undefined)
  return named.length === 0 ? undefined : named.join(', ')
}

/**
 * A locator over an open city database. Local addresses never reach the database; an IPv6 address
 * against an IPv4-only database is `not_found`. Answers are kept in a least-recently-used cache so a
 * list that shows the same few clients reads the tree once per address.
 */
export function createGeoLocator(options: GeoLocatorOptions): GeoLocator {
  const cacheSize = options.cacheSize ?? DEFAULT_CACHE_SIZE
  if (!Number.isSafeInteger(cacheSize) || cacheSize <= 0) {
    throw new GeolocationError(
      'invalid_option',
      `cacheSize must be a positive integer, got ${cacheSize}`,
    )
  }
  const { database } = options
  // A Map iterates in insertion order: re-inserting on a hit makes the first key the least recent.
  const cache = new Map<string, ClientLocation>()

  const lookUp = (address: string, family: 4 | 6): ClientLocation => {
    if (isLocalAddress(address, family)) return { status: 'local' }
    if (family === 6 && database.metadata.ipVersion === 4) return { status: 'not_found' }
    const place = placeOf(database.get(address))
    return place === undefined ? { status: 'not_found' } : { status: 'found', ...place }
  }

  const locate = (ip: string | undefined): ClientLocation => {
    const normalized = ip === undefined ? undefined : normalizeAddress(ip)
    if (normalized === undefined) return { status: 'invalid' }
    const { address, family } = normalized
    const held = cache.get(address)
    if (held !== undefined) {
      cache.delete(address)
      cache.set(address, held)
      return held
    }
    const answer = lookUp(address, family)
    cache.set(address, answer)
    if (cache.size > cacheSize) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    return answer
  }

  return {
    locate,
    describe: (ip) => describeLocation(locate(ip)),
    get cachedAddresses() {
      return cache.size
    },
  }
}

/**
 * Open the MMDB city database at `databaseFile` and return a locator over it. Refuses with
 * `GeolocationError`: `database_missing` when the file is not there, `database_unreadable` when it
 * cannot be read, `database_malformed` when it is gzip-compressed or not an MMDB database.
 */
export function openGeoLocator(options: OpenGeoLocatorOptions): GeoLocator {
  const { databaseFile } = options
  let bytes: Buffer
  try {
    bytes = readFileSync(databaseFile)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw new GeolocationError(
        'database_missing',
        `the city database ${databaseFile} does not exist; download an MMDB city database ` +
          '(DB-IP City Lite or MaxMind GeoLite2 City), uncompress it, and point databaseFile at it',
        { cause: error, databaseFile },
      )
    }
    throw new GeolocationError(
      'database_unreadable',
      `the city database ${databaseFile} cannot be read (${code ?? 'unknown error'})`,
      { cause: error, databaseFile },
    )
  }
  if (bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1]) {
    throw new GeolocationError(
      'database_malformed',
      `the city database ${databaseFile} is gzip-compressed; uncompress it first`,
      { databaseFile },
    )
  }
  let database: Reader<CityResponse>
  try {
    database = new Reader<CityResponse>(bytes)
  } catch (error) {
    throw new GeolocationError(
      'database_malformed',
      `the city database ${databaseFile} is not an MMDB database: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error, databaseFile },
    )
  }
  return createGeoLocator({
    database,
    ...(options.cacheSize === undefined ? {} : { cacheSize: options.cacheSize }),
  })
}
