import { describe, expect, it } from 'vitest'

import {
  MIN_BUILD_MEMORY_MIB,
  buildMemoryMib,
  buildNodeOptions,
} from '../../scripts/lib/build-memory.mjs'

const MIB = 1024 * 1024
const UNCONSTRAINED = 2 ** 64

// getloopscale/loopzero#35: the build ran out of memory on 2 GB and 4 GB machines and said nothing
// about why. Measured on 2026-12-07 under a cgroup cap with no swap: the serial build passes with a
// 5 GiB cap and a 4352 MiB heap, and is killed with a 4 GiB cap.
describe('build memory', () => {
  it('reads the cgroup limit when it is below the machine memory', () => {
    expect(buildMemoryMib({ totalBytes: 16_000 * MIB, constrainedBytes: 4096 * MIB })).toBe(4096)
  })

  it('reads the machine memory when the process is not constrained', () => {
    expect(buildMemoryMib({ totalBytes: 8192 * MIB, constrainedBytes: UNCONSTRAINED })).toBe(8192)
    expect(buildMemoryMib({ totalBytes: 8192 * MIB, constrainedBytes: 0 })).toBe(8192)
  })

  it('refuses a machine below the measured minimum, naming both sizes and the npm install', () => {
    const plan = buildNodeOptions({ memoryMib: 3900, nodeOptions: '' })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.message).toContain('3900 MiB')
    expect(plan.message).toContain(`${MIN_BUILD_MEMORY_MIB} MiB`)
    expect(plan.message).toContain('npm i -g loopclaw')
  })

  it('gives the build all but 768 MiB as heap at the minimum', () => {
    expect(buildNodeOptions({ memoryMib: 5120, nodeOptions: '' })).toEqual({
      ok: true,
      nodeOptions: '--max-old-space-size=4352',
    })
  })

  it('caps the heap at 12288 MiB on a large machine', () => {
    expect(buildNodeOptions({ memoryMib: 65_536, nodeOptions: '--enable-source-maps' })).toEqual({
      ok: true,
      nodeOptions: '--enable-source-maps --max-old-space-size=12288',
    })
  })

  it('keeps a heap size the caller already set', () => {
    expect(
      buildNodeOptions({ memoryMib: 16_000, nodeOptions: '--max-old-space-size=6144' }),
    ).toEqual({
      ok: true,
      nodeOptions: '--max-old-space-size=6144',
    })
  })
})
