/**
 * `loopzero-host/talk`: continuous voice conversation with an agent (talk mode) and its wake-word
 * gate, independent of where the audio comes from.
 *
 * - {@link createTalkSession}: transcript → wake-word gate → agent turn → speech, one utterance at a
 *   time, with barge-in.
 * - {@link createUtteranceSegmenter}: server-side voice-activity detection and end of utterance.
 * - {@link createTalkRoutes}: the HTTP routes a browser streams its microphone to.
 * - `loopzero-host/talk-capture`: the browser side of those routes.
 */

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
