import { useI18n } from 'loopzero-ui'
import { Button } from 'loopzero-ui/button'
import {
  startTalkCapture,
  type TalkCapture,
  type TalkCaptureOptions,
  type TalkWireEvent,
  type WakeGateState,
} from 'loopzero-host/talk-capture'
import { startKeywordWakeDetector, type TalkWakeDescription } from 'loopzero-host/talk-wake'
import { useEffect, useRef, useState } from 'react'

import { webchatAgentOptions } from './agent-options.js'
import { Radio } from './icons.js'

/** Where the talk routes live; `src/voice/talk.ts` spells it for the server, tied by a test. */
export const WEBCHAT_TALK = '/webchat/talk'

/** What the line under the button says: the last thing heard and the last answer. */
interface TalkLine {
  readonly heard?: string
  readonly ignored?: boolean
  readonly answer?: string
  readonly failed?: boolean
}

/** What `GET /webchat/talk` describes; `wake` is there when the wake phrase is heard on the device. */
interface TalkDescription {
  readonly wake?: TalkWakeDescription
}

/** The server's talk description, or `undefined` while talk mode is off: `GET /webchat/talk` answers 200 only then. */
function useTalkDescription(token: string | undefined): TalkDescription | undefined {
  const [description, setDescription] = useState<TalkDescription | undefined>(undefined)
  useEffect(() => {
    let live = true
    fetch(WEBCHAT_TALK, webchatAgentOptions(token))
      .then(async (response) => {
        const body = response.ok ? ((await response.json()) as TalkDescription) : undefined
        if (live) setDescription(body)
      })
      .catch(() => {
        // An unreachable server shows no talk button; the chat itself reports the outage.
        if (live) setDescription(undefined)
      })
    return () => {
      live = false
    }
  }, [token])
  return description
}

/**
 * Starts the capture, behind the on-device wake detector when the server publishes one (OC-101):
 * then nothing leaves the page until the detector hears the wake phrase.
 */
async function startCapture(
  options: TalkCaptureOptions,
  wake: TalkWakeDescription | undefined,
  onWakeState: (state: WakeGateState) => void,
): Promise<TalkCapture> {
  if (wake === undefined) return startTalkCapture(options)
  const detector = await startKeywordWakeDetector({
    basePath: options.basePath,
    wake,
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  })
  try {
    const capture = await startTalkCapture({ ...options, wake: { detector, onStateChange: onWakeState } })
    onWakeState('listening')
    return capture
  } catch (error) {
    detector.close()
    throw error
  }
}

/**
 * Talk mode (OC-100): a button that streams the microphone to the server and plays the spoken
 * answers, with the last utterance and answer shown under it. Voice turns use the chat's own
 * session, so they are in its history like typed ones. With on-device wake detection (OC-101) the
 * line says so while the page is only listening for the wake phrase.
 */
export function TalkControl({
  token,
  chatId,
}: {
  readonly token: string | undefined
  readonly chatId: string
}) {
  const { t } = useI18n()
  const description = useTalkDescription(token)
  const capture = useRef<TalkCapture | undefined>(undefined)
  const [state, setState] = useState<'off' | 'starting' | 'on'>('off')
  const [line, setLine] = useState<TalkLine>({})
  const [wakeState, setWakeState] = useState<WakeGateState | undefined>(undefined)
  useEffect(
    () => () => {
      void capture.current?.stop()
    },
    [],
  )
  if (description === undefined) return null

  const onEvent = (event: TalkWireEvent): void => {
    if (event.type === 'transcript') setLine({ heard: event.text, ignored: !event.accepted })
    else if (event.type === 'reply') setLine((prior) => ({ ...prior, answer: event.text }))
    else if (event.type === 'error') setLine((prior) => ({ ...prior, failed: true }))
  }
  const toggle = (): void => {
    if (state === 'on') {
      const running = capture.current
      capture.current = undefined
      setState('off')
      setWakeState(undefined)
      void running?.stop()
      return
    }
    setState('starting')
    startCapture(
      {
        basePath: WEBCHAT_TALK,
        chatId,
        headers: webchatAgentOptions(token).headers,
        onEvent,
        onError: () => {
          capture.current = undefined
          setState('off')
          setWakeState(undefined)
          setLine((prior) => ({ ...prior, failed: true }))
        },
      },
      description.wake,
      setWakeState,
    ).then(
      (started) => {
        capture.current = started
        setState('on')
      },
      () => {
        setState('off')
        setLine({ failed: true })
      },
    )
  }
  return (
    <div className="claw-talk" data-talk-state={state} data-wake-state={wakeState}>
      <Button
        variant="secondary"
        size="icon"
        type="button"
        className="claw-talk-button"
        aria-pressed={state === 'on'}
        aria-label={state === 'on' ? t('talk.stop') : t('talk.start')}
        disabled={state === 'starting'}
        onClick={toggle}
      >
        <Radio size={16} />
      </Button>
      <p className="claw-talk-line" role="status">
        {state === 'on' && wakeState === 'listening' ? (
          <span className="claw-talk-listening">{t('talk.listening')}</span>
        ) : null}
        {line.heard === undefined ? null : (
          <span className="claw-talk-heard" data-ignored={line.ignored === true}>
            {line.ignored === true ? t('talk.ignored') : null}
            {line.heard}
          </span>
        )}
        {line.answer === undefined ? null : <span className="claw-talk-answer">{line.answer}</span>}
        {line.failed === true ? <span className="claw-talk-failed">{t('talk.failed')}</span> : null}
      </p>
    </div>
  )
}
