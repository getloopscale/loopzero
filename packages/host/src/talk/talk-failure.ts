import type { TalkEvent } from './session.js'
import { TalkError, type TalkErrorCode } from './talk-error.js'

const NO_WAKE_DETECTOR = 'The wake detector is not installed.'

/** What a client is told of a failure; the cause goes to `onError` alone. */
const FAILURE_MESSAGES: Readonly<Record<TalkErrorCode, string>> = {
  invalid_option: 'The talk session is misconfigured.',
  invalid_wav: 'The audio could not be read.',
  unsupported_wav: 'The audio format is not supported.',
  transcription_failed: 'The speech could not be transcribed.',
  reply_failed: 'The assistant could not answer.',
  speech_failed: 'The answer could not be spoken.',
  wake_engine_missing: NO_WAKE_DETECTOR,
  wake_model_missing: NO_WAKE_DETECTOR,
  wake_file_mismatch: NO_WAKE_DETECTOR,
  wake_fetch_failed: NO_WAKE_DETECTOR,
  wake_build_failed: NO_WAKE_DETECTOR,
}

/** The failure as its two reports: the whole error for the server, code and text for the client. */
export function talkFailure(
  code: TalkErrorCode,
  step: string,
  cause: unknown,
): { readonly error: TalkError; readonly event: TalkEvent } {
  return {
    error: new TalkError(code, `talk: ${step} failed: ${describe(cause)}`, { cause }),
    event: { type: 'error', code, message: FAILURE_MESSAGES[code] },
  }
}

function describe(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause)
}
