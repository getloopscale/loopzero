/**
 * How much memory the workspace build gets, and whether this machine has enough to start it
 * (getloopscale/loopzero#35). The type declaration builds of the larger packages need several GiB
 * of heap; on a smaller machine the build used to die near the end with an out-of-memory error that
 * did not say what to do.
 *
 * Measured on 2026-12-07 under a cgroup memory cap with no swap, building `loopclaw...` one package
 * at a time: a 5 GiB cap with a 4352 MiB heap passes, a 4 GiB cap is killed in loopzero-host's
 * declaration build. The heap follows the rule of OpenClaw's source build: the memory limit less
 * 768 MiB for everything outside the heap, at most 12288 MiB.
 */

export const MIN_BUILD_MEMORY_MIB = 5120
const NON_HEAP_MIB = 768
const MAX_HEAP_MIB = 12288
const MIB = 1024 * 1024
const HEAP_FLAG = '--max-old-space-size'

/**
 * The memory the build may use: the cgroup limit when one is set below the machine memory,
 * otherwise the machine memory. Node reports no limit as 0 or as 2^64.
 * @param {{ totalBytes: number, constrainedBytes: number }} memory
 */
export function buildMemoryMib({ totalBytes, constrainedBytes }) {
  const limited = constrainedBytes > 0 && constrainedBytes < totalBytes
  return Math.floor((limited ? constrainedBytes : totalBytes) / MIB)
}

/**
 * The NODE_OPTIONS the build runs with, or why this machine cannot run it. A heap size the caller
 * already set is kept.
 * @param {{ memoryMib: number, nodeOptions: string }} input
 */
export function buildNodeOptions({ memoryMib, nodeOptions }) {
  if (memoryMib < MIN_BUILD_MEMORY_MIB) {
    return {
      ok: false,
      message:
        `building from a checkout needs at least ${MIN_BUILD_MEMORY_MIB} MiB of memory and this machine has ${memoryMib} MiB ` +
        '(getloopscale/loopzero#35). Install the published package instead, which builds nothing: npm i -g loopclaw',
    }
  }
  if (nodeOptions.includes(HEAP_FLAG)) return { ok: true, nodeOptions }
  const heap = `${HEAP_FLAG}=${Math.min(memoryMib - NON_HEAP_MIB, MAX_HEAP_MIB)}`
  return {
    ok: true,
    nodeOptions: nodeOptions.trim() === '' ? heap : `${nodeOptions.trim()} ${heap}`,
  }
}
