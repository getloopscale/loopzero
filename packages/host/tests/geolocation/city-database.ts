/**
 * Writes a small MMDB city database (MaxMind DB format 2.0) for the tests: an IPv6 search tree with
 * 24-bit records, IPv4 networks under `::/96`, and a data section of city records shaped like
 * `mmdb-lib`'s `CityResponse`. Enough of the format for `mmdb-lib`'s `Reader` to open and search it,
 * so the tests exercise the real reader instead of a stand-in.
 */
import type { CityResponse } from 'mmdb-lib'

type Value = string | number | bigint | readonly Value[] | { readonly [key: string]: Value }

const TYPE = { string: 2, map: 7, uint16: 5, uint32: 6, uint64: 9, array: 11 } as const

function control(dataType: number, size: number): Buffer {
  const head: number[] = []
  let sizeBits = size
  const extra: number[] = []
  if (size >= 29) {
    if (size > 284) throw new Error(`test database: a value of size ${size} is too large`)
    sizeBits = 29
    extra.push(size - 29)
  }
  if (dataType <= 7) head.push((dataType << 5) | sizeBits)
  else head.push(sizeBits, dataType - 7)
  return Buffer.from([...head, ...extra])
}

function unsigned(dataType: number, value: bigint): Buffer {
  const bytes: number[] = []
  for (let rest = value; rest > 0n; rest >>= 8n) bytes.unshift(Number(rest & 0xffn))
  return Buffer.concat([control(dataType, bytes.length), Buffer.from(bytes)])
}

function encode(value: Value): Buffer {
  if (typeof value === 'string') {
    const text = Buffer.from(value, 'utf8')
    return Buffer.concat([control(TYPE.string, text.length), text])
  }
  if (typeof value === 'number') return unsigned(TYPE.uint32, BigInt(value))
  if (typeof value === 'bigint') return unsigned(TYPE.uint64, value)
  if (Array.isArray(value)) {
    const items = value as readonly Value[]
    return Buffer.concat([control(TYPE.array, items.length), ...items.map(encode)])
  }
  const entries = Object.entries(value as Readonly<Record<string, Value>>)
  return Buffer.concat([
    control(TYPE.map, entries.length),
    ...entries.flatMap(([key, item]) => [encode(key), encode(item)]),
  ])
}

/** The 128 bits of an IPv6 address, or of an IPv4 address placed under `::/96`. */
function bitsOf(address: string): number[] {
  const groups: number[] = []
  if (address.includes('.')) {
    groups.push(0, 0, 0, 0, 0, 0)
    const [a = 0, b = 0, c = 0, d = 0] = address.split('.').map(Number)
    groups.push((a << 8) | b, (c << 8) | d)
  } else {
    const [head = '', tail = ''] = address.split('::')
    const left = head === '' ? [] : head.split(':')
    const right = tail === '' ? [] : tail.split(':')
    const middle = Array<string>(8 - left.length - right.length).fill('0')
    groups.push(...[...left, ...middle, ...right].map((group) => parseInt(group, 16)))
  }
  return groups.flatMap((group) => Array.from({ length: 16 }, (_, i) => (group >> (15 - i)) & 1))
}

type Slot = { kind: 'empty' } | { kind: 'node'; index: number } | { kind: 'data'; offset: number }

/** One network of the database: `203.0.113.0/24` or `2001:db8::/32`, and the record it maps to. */
export interface TestNetwork {
  readonly cidr: string
  readonly record: CityResponse
}

/** A city record with the parts the locator reads. */
export function cityRecord(place: {
  city?: string
  region?: string
  country?: string
  countryCode?: string
}): CityResponse {
  return {
    ...(place.city === undefined ? {} : { city: { geoname_id: 1, names: { en: place.city } } }),
    ...(place.region === undefined
      ? {}
      : { subdivisions: [{ geoname_id: 2, iso_code: 'XX', names: { en: place.region } }] }),
    ...(place.country === undefined && place.countryCode === undefined
      ? {}
      : {
          country: {
            geoname_id: 3,
            iso_code: place.countryCode ?? '',
            names: place.country === undefined ? {} : { en: place.country },
          },
        }),
  } as unknown as CityResponse
}

/** The bytes of an MMDB database mapping each network to its record. */
export function buildCityDatabase(networks: readonly TestNetwork[]): Buffer {
  const data: Buffer[] = []
  let dataLength = 0
  const nodes: [Slot, Slot][] = [[{ kind: 'empty' }, { kind: 'empty' }]]
  for (const { cidr, record } of networks) {
    const [address = '', prefix = ''] = cidr.split('/')
    const bits = bitsOf(address)
    const depth = (address.includes('.') ? 96 : 0) + Number(prefix)
    const encoded = encode(record as unknown as Value)
    const offset = dataLength
    data.push(encoded)
    dataLength += encoded.length
    let node = 0
    for (let i = 0; i < depth; i += 1) {
      const bit = bits[i] as 0 | 1
      const pair = nodes[node]
      if (i === depth - 1) {
        pair[bit] = { kind: 'data', offset }
        break
      }
      const slot = pair[bit]
      if (slot.kind === 'node') {
        node = slot.index
        continue
      }
      nodes.push([{ kind: 'empty' }, { kind: 'empty' }])
      pair[bit] = { kind: 'node', index: nodes.length - 1 }
      node = nodes.length - 1
    }
  }
  const nodeCount = nodes.length
  const recordValue = (slot: Slot): number => {
    if (slot.kind === 'node') return slot.index
    if (slot.kind === 'empty') return nodeCount
    return nodeCount + 16 + slot.offset
  }
  const tree = Buffer.alloc(nodeCount * 6)
  nodes.forEach(([left, right], index) => {
    tree.writeUIntBE(recordValue(left), index * 6, 3)
    tree.writeUIntBE(recordValue(right), index * 6 + 3, 3)
  })
  const metadata = encode({
    binary_format_major_version: 2,
    binary_format_minor_version: 0,
    build_epoch: 1_700_000_000n,
    database_type: 'Test-City',
    description: { en: 'loopzero-host test database' },
    ip_version: 6,
    languages: ['en'],
    node_count: nodeCount,
    record_size: 24,
  })
  return Buffer.concat([
    tree,
    Buffer.alloc(16),
    ...data,
    Buffer.from('abcdef4d61784d696e642e636f6d', 'hex'),
    metadata,
  ])
}
