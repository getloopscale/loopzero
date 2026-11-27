import { join } from 'node:path'

import { createNodeServer } from 'loopzero-http/runtime/node'
import { createSkillsRegistryHandler } from 'loopzero-skills-registry'

/**
 * The reference skill registry entry (OC-72): `node dist/skills-registry-main.js`. Needs
 * `LOOPCLAW_SKILLS_REGISTRY_TOKEN`; `LOOPCLAW_SKILLS_REGISTRY_DIR` (default `./skills-registry`) and
 * `LOOPCLAW_SKILLS_REGISTRY_PORT` (default 8787). Binds 127.0.0.1.
 */
const token = process.env['LOOPCLAW_SKILLS_REGISTRY_TOKEN'] ?? ''
if (token === '') {
  process.stderr.write('LOOPCLAW_SKILLS_REGISTRY_TOKEN is required\n')
  process.exit(1)
}
const dir = process.env['LOOPCLAW_SKILLS_REGISTRY_DIR'] ?? join(process.cwd(), 'skills-registry')
const port = Number(process.env['LOOPCLAW_SKILLS_REGISTRY_PORT'] ?? '8787')
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  process.stderr.write('LOOPCLAW_SKILLS_REGISTRY_PORT is not a valid port\n')
  process.exit(1)
}
createNodeServer(createSkillsRegistryHandler({ dir, token }))
  .listen(port, '127.0.0.1')
  .then(
    () => process.stderr.write(`skills registry listening on 127.0.0.1:${port}\n`),
    (error: unknown) => {
      process.stderr.write(`skills registry cannot start: ${String(error)}\n`)
      process.exit(1)
    },
  )
