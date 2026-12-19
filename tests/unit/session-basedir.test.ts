/**
 * Agent session transcripts are runtime state, so they live under the project's state root
 * (`stateRoot(cwd)` in `loopzero-sdk/persistence`: `LOOPZERO_STATE_DIR`, else
 * `~/.loopzero/projects/<encoded cwd>`), which is where the SDK writes them when no transcript
 * directory is named. The framework used to name `<app>/.data/agent-sessions`, which put every
 * conversation inside the app's tree. It now names none, so a served agent and a terminal agent keep
 * their transcripts in the same place and `loopzero agent sessions gc` finds them.
 */
import { describe, expect, it } from 'vitest'

import { agentRunLocation } from '../../packages/loopzero/src/server/agent/mount-agent.js'

describe('agentRunLocation: where a served agent runs and writes', () => {
  it('names no transcript directory, so the SDK writes under the state root', () => {
    const location = agentRunLocation({ memory: { enabled: true } }, '/app')

    expect(location).not.toHaveProperty('baseDir')
    expect(location).not.toHaveProperty('sessionDir')
  })

  it('still names the app root as the cwd when the agent enabled memory', () => {
    expect(agentRunLocation({ memory: { enabled: true } }, '/app')).toEqual({ cwd: '/app' })
  })

  it('names the app root for file-based config discovery', () => {
    expect(agentRunLocation({ settingSources: ['project'] }, '/app')).toEqual({ cwd: '/app' })
  })

  it('leaves the cwd to the SDK when the agent asked for neither', () => {
    expect(agentRunLocation({}, '/app')).toEqual({ cwd: undefined })
  })
})
