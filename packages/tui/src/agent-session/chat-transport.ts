import { homedir } from 'node:os'

import { InProcessTransport } from '@getloopscale/loopzero-agents/client'
import { streamAgentTurnInProcess } from '@getloopscale/loopzero-agents'

import { buildChatAgent } from '@loopcode/agent'
import { resolveEffectiveConfig, type ReasoningEffort } from '@loopcode/agent/config'
import {
  resolveCredentialForModel,
  routeToCredential,
  type ResolvedCredential,
} from '@loopcode/agent/auth'
import type { AttachedImage } from '@loopcode/agent/context'
import type { SessionPtyOwner } from '@loopcode/agent/pty'
import { workingDirectory } from '../working-directory.js'
export interface ChatTransportDeps {
  getEffort: () => ReasoningEffort
  getSessionId: () => string
  takePendingImages: () => AttachedImage[] | undefined
  takePendingModel: () => string | undefined
  credential: () => ResolvedCredential | { error: Error }
  getSessionPty: () => SessionPtyOwner
}

export function createChatTransport(deps: ChatTransportDeps): InProcessTransport {
  return new InProcessTransport({
    run: (input) =>
      (async function* () {
        const images = deps.takePendingImages()
        const c = deps.credential()
        const commandModel = deps.takePendingModel()
        const model =
          commandModel ??
          routeToCredential(c, resolveEffectiveConfig({ cwd: workingDirectory() }).model)
        const key = (await resolveCredentialForModel(model, { env: process.env, home: homedir() }))
          .apiKey
        yield* streamAgentTurnInProcess(
          {
            default: buildChatAgent({
              reasoning_effort: deps.getEffort(),
              ...(model !== undefined ? { model } : {}),
              sessionPty: deps.getSessionPty(),
            }),
          },
          key,
          {
            ...input,
            sessionId: deps.getSessionId(),
            ...(images !== undefined ? { images } : {}),
          },
        )
      })(),
  })
}
