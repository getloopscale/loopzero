import { useI18n } from 'loopzero-ui'
import { useCallback } from 'react'

import { readScheduledAnswers, useOperatorRead } from './operator-rpc.js'

/** How often the answers are read again: a job answers within seconds of its time. */
const SCHEDULED_MS = 5_000

/**
 * What the jobs scheduled from this chat answered (getloopscale/loopzero#53). A WebChat chat has no
 * adapter to push to, so its jobs answer into the local inbox and the page reads them back here, in
 * the owner's browser only. Nothing is drawn until a job has answered.
 */
export function ScheduledAnswers({ chatId }: { readonly chatId: string }) {
  const { t, locale } = useI18n()
  const read = useOperatorRead(useCallback(() => readScheduledAnswers(chatId), [chatId]), SCHEDULED_MS)
  const messages = read.result?.ok === true ? read.result.payload.messages : []
  if (messages.length === 0) return null
  return (
    <section className="claw-scheduled" aria-label={t('scheduled.title')}>
      {messages.map((message) => (
        <div key={`${String(message.at)}-${message.text.slice(0, 16)}`} className="claw-turn" data-from="scheduled">
          <p className="claw-turn-head">
            <span className="claw-turn-name">{t('scheduled.title')}</span>
            <time dateTime={new Date(message.at).toISOString()}>
              {new Date(message.at).toLocaleTimeString(locale)}
            </time>
          </p>
          <p className="claw-scheduled-text">{message.text}</p>
        </div>
      ))}
    </section>
  )
}
