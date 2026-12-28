import { useI18n } from 'loopzero-ui'
import { Button } from 'loopzero-ui/button'
import { useCallback, useState } from 'react'

import {
  answerWaitingCommand,
  type OperatorCredential,
  readWaitingCommands,
  useOperatorRead,
} from './operator-rpc.js'

/** How often the list is read again while it is shown: an answer is due within two minutes. */
const WAITING_MS = 1_500

/**
 * Added in getloopscale/loopzero#54: the shell commands waiting for the owner's answer, each with the
 * three answers a channel gives through `/approve`, `/approve always` and `/deny`. Shown in the chat of an
 * owner's browser and on the Approvals page; nothing is drawn while nothing waits.
 */
export function WaitingCommands({ credential }: { readonly credential: OperatorCredential }) {
  const { t } = useI18n()
  const read = useOperatorRead(
    useCallback(() => readWaitingCommands(credential), [credential]),
    WAITING_MS,
  )
  const [failed, setFailed] = useState<string>()
  const pending = read.result?.ok === true ? read.result.payload.pending : []
  if (pending.length === 0 && failed === undefined) return null
  const answer = (id: string, decision: 'once' | 'always' | 'deny'): void => {
    answerWaitingCommand(credential, id, decision).then(
      (result) => {
        setFailed(result.ok ? undefined : result.message)
        read.reload()
      },
      (error: unknown) => setFailed(error instanceof Error ? error.message : String(error)),
    )
  }
  return (
    <section className="claw-waiting" aria-label={t('approvals.waiting')}>
      {pending.map((waiting) => (
        <div
          key={waiting.id}
          className="claw-waiting-card"
          role="group"
          aria-label={t('approvals.run')}
        >
          <p>{t('approvals.run')}</p>
          <pre>
            <code>{waiting.command}</code>
          </pre>
          <div className="claw-waiting-actions">
            <Button size="sm" type="button" onClick={() => answer(waiting.id, 'once')}>
              {t('approvals.once')}
            </Button>
            <Button variant="secondary" size="sm" type="button" onClick={() => answer(waiting.id, 'always')}>
              {t('approvals.always')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => answer(waiting.id, 'deny')}
            >
              {t('approvals.deny')}
            </Button>
          </div>
        </div>
      ))}
      {failed === undefined ? null : (
        <p className="claw-turn-error" role="alert">
          {failed}
        </p>
      )}
    </section>
  )
}
