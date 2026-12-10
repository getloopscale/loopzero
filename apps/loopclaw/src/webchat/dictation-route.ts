import { WEBCHAT_DICTATION_PATH } from './paths.js'

const NO_STORE = { 'cache-control': 'no-store' }

/** The longest recording taken: a few minutes of Opus, far under what a minute of dictation weighs. */
const MAX_RECORDING_BYTES = 10 * 1024 * 1024

/** How long a transcription may take before the page is told it failed. */
const TRANSCRIPTION_TIMEOUT_MS = 60_000

/**
 * `POST /webchat/dictation` with the recording as the body (`audio/*`), behind the gate of a chat
 * post (getloopscale/loopzero#76). Answers `{ text }`; the page puts it in the composer and sends
 * nothing. 400 for an empty or non-audio body, 413 past 10 MB, 502 with the provider's failure.
 */
export function withDictation(
  next: (request: Request) => Promise<Response>,
  auth: (request: Request) => { identity?: string } | Response,
  dictate: (audio: Uint8Array, mediaType: string, signal: AbortSignal) => Promise<string>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (new URL(request.url).pathname !== WEBCHAT_DICTATION_PATH) return next(request)
    const allowed = auth(request)
    if (allowed instanceof Response) return allowed
    // A visitor the trusted proxy signed in would transcribe on the owner's speech key.
    if (allowed.identity !== undefined && allowed.identity !== '') {
      return Response.json({ error: 'only the owner dictates' }, { status: 403, headers: NO_STORE })
    }
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { allow: 'POST', ...NO_STORE } })
    const mediaType = request.headers.get('content-type') ?? ''
    if (!mediaType.toLowerCase().startsWith('audio/')) {
      return Response.json({ error: 'expected an audio/* recording' }, { status: 400, headers: NO_STORE })
    }
    const declared = Number(request.headers.get('content-length') ?? '0')
    if (declared > MAX_RECORDING_BYTES) {
      return Response.json({ error: 'the recording is over 10 MB' }, { status: 413, headers: NO_STORE })
    }
    const audio = new Uint8Array(await request.arrayBuffer())
    if (audio.byteLength > MAX_RECORDING_BYTES) {
      return Response.json({ error: 'the recording is over 10 MB' }, { status: 413, headers: NO_STORE })
    }
    if (audio.byteLength === 0) {
      return Response.json({ error: 'the recording is empty' }, { status: 400, headers: NO_STORE })
    }
    try {
      const text = await dictate(audio, mediaType, AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS))
      return Response.json({ text }, { headers: NO_STORE })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return Response.json({ error: message }, { status: 502, headers: NO_STORE })
    }
  }
}
