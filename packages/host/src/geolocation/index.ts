/**
 * `loopzero-host/geolocation`: a coarse city for a client IP address, from an MMDB city database
 * kept on this host. A lookup never leaves the process.
 *
 * - `openGeoLocator({ databaseFile })` reads the database (DB-IP City Lite or MaxMind GeoLite2 City;
 *   both licences require attribution wherever the answer is shown).
 * - Loopback, private, carrier-grade NAT and link-local addresses are answered as `local` without a
 *   lookup; answers are kept in an LRU cache.
 * - A missing, unreadable or malformed file is refused with `GeolocationError` when the locator is
 *   opened.
 */
export { GeolocationError } from './errors.js'
export type { GeolocationErrorCode } from './errors.js'
export { createGeoLocator, describeLocation, openGeoLocator } from './geo-locator.js'
export type {
  CityDatabase,
  ClientLocation,
  ClientPlace,
  GeoLocator,
  GeoLocatorOptions,
  OpenGeoLocatorOptions,
} from './geo-locator.js'
export { isLocalAddress, normalizeAddress } from './local-address.js'
