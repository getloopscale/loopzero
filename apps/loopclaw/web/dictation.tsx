import { useI18n } from 'loopzero-ui'
import { Button } from 'loopzero-ui/button'
import { useRef, useState } from 'react'

import { WEBCHAT_DICTATION, webchatAgentOptions } from './agent-options.js'
import { Mic } from './icons.js'

/** Send a recording to `POST /webchat/dictation` and return its transcript, or fail with the server's reason. */
async function transcribe(token: string | undefined, audio: Blob): Promise<string> {
  const response = await fetch(WEBCHAT_DICTATION, {
    method: 'POST',
    headers: {
      ...webchatAgentOptions(token).headers,
      'content-type': audio.type === '' ? 'audio/webm' : audio.type,
    },
    body: audio,
  })
  const body = (await response.json().catch(() => ({}))) as { text?: unknown; error?: unknown }
  if (!response.ok || typeof body.text !== 'string') {
    throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${String(response.status)}`)
  }
  return body.text
}

/** Whether this page can record: the microphone API exists only over HTTPS or on localhost. */
function canRecord(): boolean {
  return navigator.mediaDevices?.getUserMedia !== undefined && typeof MediaRecorder !== 'undefined'
}

/**
 * The composer's dictation button (getloopscale/loopzero#76): a first click records, a second stops;
 * the server transcribes and `onText` gets the text, which the composer puts at the cursor. Nothing
 * is sent. Talk mode, which answers out loud, is a separate control.
 */
export function DictationButton({
  token,
  onText,
}: {
  readonly token: string | undefined
  readonly onText: (text: string) => void
}) {
  const { t } = useI18n()
  const [state, setState] = useState<'idle' | 'recording' | 'transcribing'>('idle')
  const [problem, setProblem] = useState<string>()
  const recorder = useRef<MediaRecorder | undefined>(undefined)
  const start = async (): Promise<void> => {
    setProblem(undefined)
    if (!canRecord()) {
      setProblem(t('dictation.unsupported'))
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setProblem(t('dictation.noMicrophone'))
      return
    }
    const recording = new MediaRecorder(stream)
    const chunks: Blob[] = []
    recording.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data)
    }
    recording.onstop = () => {
      for (const track of stream.getTracks()) track.stop()
      setState('transcribing')
      transcribe(token, new Blob(chunks, { type: recording.mimeType })).then(
        (text) => {
          setState('idle')
          if (text.trim() !== '') onText(text.trim())
        },
        (error: unknown) => {
          setState('idle')
          setProblem(t('dictation.failed', { reason: error instanceof Error ? error.message : String(error) }))
        },
      )
    }
    recorder.current = recording
    recording.start()
    setState('recording')
  }
  const toggle = (): void => {
    if (state === 'recording') recorder.current?.stop()
    else if (state === 'idle') void start()
  }
  const label =
    state === 'recording'
      ? t('dictation.stop')
      : state === 'transcribing'
        ? t('dictation.transcribing')
        : t('dictation.start')
  return (
    <span className="claw-dictation">
      {problem === undefined ? null : (
        <span className="claw-dictation-problem" role="alert">
          {problem}
        </span>
      )}
      <Button
        variant="secondary"
        size="icon"
        type="button"
        className="claw-talk-button"
        data-dictation
        aria-label={label}
        title={label}
        aria-pressed={state === 'recording'}
        aria-busy={state === 'transcribing'}
        disabled={state === 'transcribing'}
        onClick={toggle}
      >
        <Mic />
      </Button>
    </span>
  )
}
