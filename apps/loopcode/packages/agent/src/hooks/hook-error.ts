import { LoopZeroAgentError } from 'loopzero-agents'

export class HookError extends LoopZeroAgentError {
  override readonly name = 'HookError'

  constructor(message: string) {
    super(message)
  }
}
