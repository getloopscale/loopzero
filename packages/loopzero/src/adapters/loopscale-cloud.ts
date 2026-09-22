/**
 * LoopScaleCloud deploy adapter (Wave 3 v2.0 thin validator).
 *
 * Per ADR-0012 (mission expansion) + 2026-06-05 owner architectural decision,
 * LoopZero OSS does NOT emit K8s manifests. This adapter is intentionally thin:
 *   1. Validates the `.loopzero/services.json` manifest shape (existing zod gate)
 *   2. Logs the services that will be deployed (visibility)
 *   3. Returns — bundle is ready for upload
 *
 * K8s manifest emission lives ENTIRELY inside LoopScaleCloud (proprietary Go code)
 * upon receiving the upload. Rationale: OSS framework MUST emit formats
 * consumed by public/open systems OR neutral exchange formats; NOT formats
 * consumed by proprietary closed systems. Exposing K8s shape here would leak
 * LoopScaleCloud-internal infrastructure choices into the OSS surface.
 */
import type { LoopZeroConfig } from '../config/schema.js'
import { prepareLoopScaleCloudArtifacts, readManifest } from '../services/index.js'

import type { DeployAdapter } from './types.js'

export const loopScaleCloudAdapter: DeployAdapter = {
  name: 'loopscale-cloud',
  // #382 — this adapter validates the manifest and prepares a bundle; it
  // emits no request handler, so it makes no streaming claim.
  streamsResponses: false,
  // This adapter emits no request handler -- LoopScaleCloud's proprietary runtime
  // serves the bundle. What that runtime applies is not knowable from here, and
  // reporting the config as dropped would be asserting rather than measuring.
  appliesConfig: 'runtime-not-emitted-here',
  // B-257 — emits no request handler; this build cannot answer for that runtime.
  enforcesRateLimit: 'not-ours-to-judge',

  build(_config: LoopZeroConfig, cwd: string): Promise<void> {
    const manifest = readManifest(cwd)
    const artifacts = prepareLoopScaleCloudArtifacts(manifest)
    const summary =
      artifacts.services.length === 0 ? 'TS-only app (no services)' : artifacts.services.join(', ')
    // eslint-disable-next-line no-console -- CLI build progress
    console.log(
      `[loopscale-cloud] Wave 3 v2.0: manifest schemaVersion=${String(artifacts.manifestVersion)}, ` +
        `services=${summary}. Bundle ready for upload — LoopScaleCloud emits K8s manifests internally upon deploy.`,
    )
    return Promise.resolve()
  },
}
