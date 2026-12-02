import { HostError } from '../host-error.js'

/** Why a talk operation failed. Stable, machine-readable. */
export type TalkErrorCode =
  | 'invalid_option'
  | 'invalid_wav'
  | 'unsupported_wav'
  | 'transcription_failed'
  | 'reply_failed'
  | 'speech_failed'
  /** On-device wake detection: the engine `loopzero-talk-wake build-engine` builds is not there. */
  | 'wake_engine_missing'
  /** On-device wake detection: the model `loopzero-talk-wake fetch-model` fetches is not there. */
  | 'wake_model_missing'
  /** A wake engine or model file, or the downloaded archive, is not the pinned one. */
  | 'wake_file_mismatch'
  | 'wake_fetch_failed'
  | 'wake_build_failed'

/** Every failure of `loopzero-host/talk`: a {@link HostError} with a {@link TalkErrorCode}. */
export class TalkError extends HostError {
  declare readonly code: TalkErrorCode

  constructor(code: TalkErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'TalkError'
  }
}

export function requirePositive(name: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new TalkError('invalid_option', `${name} must be a positive number, got ${String(value)}`)
  }
  return value
}
