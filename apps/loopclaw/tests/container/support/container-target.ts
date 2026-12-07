import { existsSync } from 'node:fs'

/**
 * Which machine the clean-container install check runs on (OC-133). Unset, it is the host's own
 * architecture in `node:22-bookworm`, as before. `LOOPCLAW_CONTAINER_PLATFORM=linux/arm64` runs it
 * in `ubuntu:22.04`, the base of JetPack 6 on an NVIDIA Jetson, which has no Node. There,
 * `install.container.test.ts` builds from a checkout, which ran out of memory on 2 GB and 4 GB hosts
 * (getloopscale/loopzero#35), and `registry-install.container.test.ts` installs the published
 * package, the path the Jetson and Boat guides document.
 */
export interface ContainerTarget {
  /** `docker run --platform`, or undefined for the host's own. */
  readonly platform: string | undefined
  readonly image: string
  /** Root commands that bring the image to what the guide lists as prerequisites. */
  readonly prepareAsRoot: string | undefined
  /** What `uname -m` must print inside the container, or undefined when it is the host's. */
  readonly machine: string | undefined
  /** Why the check cannot run on this host, or undefined when it can. */
  readonly skipReason: string | undefined
}

/** Where `tonistiigi/binfmt --install arm64` registers the emulator that runs arm64 images on x86_64. */
export const AARCH64_BINFMT_HANDLER = '/proc/sys/fs/binfmt_misc/qemu-aarch64'

export class ContainerPlatformError extends Error {
  override readonly name = 'ContainerPlatformError'
}

export function containerTarget(
  platform: string | undefined,
  host: { readonly arch: string; readonly hasHandler: (path: string) => boolean } = { arch: process.arch, hasHandler: existsSync },
): ContainerTarget {
  if (platform === undefined || platform === '') {
    return { platform: undefined, image: 'node:22-bookworm', prepareAsRoot: undefined, machine: undefined, skipReason: undefined }
  }
  if (platform !== 'linux/arm64') {
    throw new ContainerPlatformError(`LOOPCLAW_CONTAINER_PLATFORM=${platform} is not supported; use linux/arm64 or leave it unset`)
  }
  const emulated = host.arch !== 'arm64'
  const skipReason =
    emulated && !host.hasHandler(AARCH64_BINFMT_HANDLER)
      ? `linux/arm64 needs an aarch64 binfmt handler on this ${host.arch} host and ${AARCH64_BINFMT_HANDLER} does not exist; register one with \`docker run --privileged --rm tonistiigi/binfmt --install arm64\``
      : undefined
  return {
    platform,
    image: 'ubuntu:22.04',
    prepareAsRoot:
      'apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends git curl ca-certificates python3 make g++',
    machine: 'aarch64',
    skipReason,
  }
}
