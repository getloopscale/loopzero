import { useI18n } from 'loopzero-ui'
import { startTalkCapture, type TalkCapture, type TalkWireEvent } from 'loopzero-host/talk-capture'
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

/** Whether the server has talk mode on: `GET /webchat/talk` answers 200 only then. */
function useTalkAvailable(token: string | undefined): boolean {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let live = true
    fetch(WEBCHAT_TALK, webchatAgentOptions(token))
      .then((response) => {
        if (live) setAvailable(response.ok)
      })
      .catch(() => {
        // An unreachable server shows no talk button; the chat itself reports the outage.
        if (live) setAvailable(false)
      })
    return () => {
      live = false
    }
  }, [token])
  return available
}

/**
 * Talk mode (OC-100): a button that streams the microphone to the server and plays the spoken
 * answers, with the last utterance and answer shown under it. Voice turns use the chat's own
 * session, so they are in its history like typed ones.
 */
export function TalkControl({
  token,
  chatId,
}: {
  readonly token: string | undefined
  readonly chatId: string
}) {
  const { t } = useI18n()
  const available = useTalkAvailable(token)
  const capture = useRef<TalkCapture | undefined>(undefined)
  const [state, setState] = useState<'off' | 'starting' | 'on'>('off')
  const [line, setLine] = useState<TalkLine>({})
  useEffect(
    () => () => {
      void capture.current?.stop()
    },
    [],
  )
  if (!available) return null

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
      void running?.stop()
      return
    }
    setState('starting')
    startTalkCapture({
      basePath: WEBCHAT_TALK,
      chatId,
      headers: webchatAgentOptions(token).headers,
      onEvent,
      onError: () => {
        capture.current = undefined
        setState('off')
        setLine((prior) => ({ ...prior, failed: true }))
      },
    }).then(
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
    <div className="claw-talk" data-talk-state={state}>
      <button
        type="button"
        className="claw-talk-button"
        aria-pressed={state === 'on'}
        aria-label={state === 'on' ? t('talk.stop') : t('talk.start')}
        disabled={state === 'starting'}
        onClick={toggle}
      >
        <Radio size={16} />
      </button>
      <p className="claw-talk-line" role="status">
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
