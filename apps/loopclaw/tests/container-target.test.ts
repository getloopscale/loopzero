import { describe, expect, it } from 'vitest'

import { AARCH64_BINFMT_HANDLER, ContainerPlatformError, containerTarget } from './container/support/container-target.js'

/** The platform switch of the clean-container install check (OC-133), without Docker. */
describe('the container install check target', () => {
  it('unset, it is the host architecture in node:22-bookworm', () => {
    const target = containerTarget(undefined, { arch: 'x64', hasHandler: () => false })

    expect(target).toEqual({ platform: undefined, image: 'node:22-bookworm', prepareAsRoot: undefined, machine: undefined, skipReason: undefined })
  })

  it('linux/arm64 runs ubuntu:22.04 with no Node, expecting aarch64', () => {
    const target = containerTarget('linux/arm64', { arch: 'x64', hasHandler: (path) => path === AARCH64_BINFMT_HANDLER })

    expect(target.image).toBe('ubuntu:22.04')
    expect(target.platform).toBe('linux/arm64')
    expect(target.machine).toBe('aarch64')
    expect(target.prepareAsRoot).not.toContain('nodejs')
    expect(target.skipReason).toBeUndefined()
  })

  it('linux/arm64 on an x86_64 host without the aarch64 handler is skipped, naming the handler and how to add it', () => {
    const target = containerTarget('linux/arm64', { arch: 'x64', hasHandler: () => false })

    expect(target.skipReason).toContain(AARCH64_BINFMT_HANDLER)
    expect(target.skipReason).toContain('tonistiigi/binfmt --install arm64')
  })

  it('linux/arm64 on an arm64 host needs no emulator', () => {
    expect(containerTarget('linux/arm64', { arch: 'arm64', hasHandler: () => false }).skipReason).toBeUndefined()
  })

  it('any other platform is refused by name', () => {
    expect(() => containerTarget('linux/riscv64')).toThrow(ContainerPlatformError)
    expect(() => containerTarget('linux/riscv64')).toThrow('LOOPCLAW_CONTAINER_PLATFORM=linux/riscv64 is not supported; use linux/arm64 or leave it unset')
  })
})
