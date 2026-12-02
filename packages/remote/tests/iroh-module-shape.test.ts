import * as iroh from '@number0/iroh'
import { describe, expect, it } from 'vitest'

import { type IrohModule, loadIrohModule } from '../src/iroh/iroh-module.js'

// The restated types must accept the published module: `tsc` fails here when 1.2.0's declarations drift.
const published: IrohModule = iroh

describe('the iroh module seam', () => {
  it('loads the installed @number0/iroh with every factory the transport calls', () => {
    const loaded = loadIrohModule()
    expect(typeof loaded.Endpoint.builder).toBe('function')
    expect(typeof loaded.RelayMode.customFromUrls).toBe('function')
    expect(typeof loaded.EndpointId.fromString).toBe('function')
    expect(loaded.EndpointAddr).toBe(published.EndpointAddr)
  })
})
