/**
 * The floor is the narrowest `engines.node` among LoopClaw's dependencies: `indexeddbshim` (Matrix
 * end-to-end encryption) declares `^22.18.0 || >=24.11.0` (getloopscale/loopzero#36). It also covers
 * node:sqlite's online backup API, which first shipped in Node 22.16 and 23.8.
 */
export function assertSupportedRuntime(version = process.versions.node): void {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch) ||
      !((major === 22 && minor >= 18) || (major === 24 && minor >= 11) || major >= 25)) {
    throw new Error(`LoopClaw requires Node 22.18.0 or later in Node 22, or Node 24.11.0 or later (found ${version})`)
  }
}

assertSupportedRuntime()
