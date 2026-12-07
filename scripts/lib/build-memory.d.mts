/** Types for `build-memory.mjs`, so the root test imports it without a suppression. */

export declare const MIN_BUILD_MEMORY_MIB: number
export declare function buildMemoryMib(memory: {
  totalBytes: number
  constrainedBytes: number
}): number
export declare function buildNodeOptions(input: {
  memoryMib: number
  nodeOptions: string
}): { ok: true; nodeOptions: string } | { ok: false; message: string }
