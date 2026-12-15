/**
 * `loopzero-host/talk`: continuous voice conversation with an agent (talk mode) and its wake-word
 * gate, independent of where the audio comes from.
 *
 * - {@link createTalkSession}: transcript → wake-word gate → agent turn → speech, one utterance at a
 *   time, with barge-in. With `realtime`, one voice model hears, answers and speaks instead.
 * - {@link createUtteranceSegmenter}: server-side voice-activity detection and end of utterance.
 * - {@link createTalkRoutes}: the HTTP routes a browser streams its microphone to.
 * - `loopzero-host/talk-capture`: the browser side of those routes.
 * - {@link loadWakeAssets}, {@link fetchWakeModel}, {@link buildWakeEngine}: on-device wake detection,
 *   whose browser side is `loopzero-host/talk-wake`; the CLI is `loopzero-talk-wake`.
 */

export type {
  RealtimeTalkSessionOptions,
  TalkRealtimeEvent,
  TalkRealtimeVoice,
} from './realtime-session.js'
export {
  createTalkRoutes,
  type TalkRoutes,
  type TalkRoutesOptions,
  type TalkSegmenterTuning,
  type TalkWireEvent,
} from './routes.js'
export {
  createUtteranceSegmenter,
  type UtteranceSegmenter,
  type UtteranceSegmenterOptions,
} from './segmenter.js'
export {
  createTalkSession,
  type TalkEvent,
  type TalkOutcome,
  type TalkSession,
  type TalkSessionOptions,
  type TalkSpeech,
} from './session.js'
export { TalkError, type TalkErrorCode } from './talk-error.js'
export { matchWakeWord, type WakeWordMatch } from './wake-word.js'
export { decodeWav, encodeWav, type PcmAudio } from './wav.js'
export {
  buildWakeEngine,
  type BuildWakeEngineOptions,
  type CommandRunner,
  defaultWakeEngineDir,
  defaultWakeModelDir,
  fetchWakeModel,
  type FetchWakeModelOptions,
  loadWakeAssets,
  type LoadWakeAssetsOptions,
  type PinnedFile,
  type TalkWakeDescription,
  type TalkWakeFile,
  verifyPinnedFiles,
  WAKE_CLI,
  WAKE_ENGINE,
  WAKE_MODEL,
  type WakeAssets,
} from './wake-assets.js'
export {
  encodeWakePhrase,
  readSentencePieceModel,
  type SentencePieceModel,
  wakeKeywords,
  type WakeKeywords,
  type WakeKeywordTuning,
} from './wake-keywords.js'
