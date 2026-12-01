/** OC-17: the mailbox the e-mail trigger watches, read from LoopClaw's own settings. */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { EmailCursorFileError, emailCursorConfig, fileEmailCursorStore } from '../src/channels/email-cursor-store.js'
import { resolvePlatforms } from '../src/channels/platforms.js'

const MAILBOX = {
  LOOPCLAW_EMAIL_ADDRESS: 'bot@example.test',
  LOOPCLAW_EMAIL_PASSWORD: 'mail-password-value',
  LOOPCLAW_EMAIL_IMAP_HOST: 'mail.example.test',
  LOOPCLAW_EMAIL_SMTP_HOST: 'mail.example.test',
}

describe('the e-mail platform settings', () => {
  it('passes the IMAP and SMTP ports of a mailbox served on non-standard ports', () => {
    const { configured } = resolvePlatforms({ ...MAILBOX, LOOPCLAW_EMAIL_IMAP_PORT: '1143', LOOPCLAW_EMAIL_SMTP_PORT: '1025' })
    expect(configured.find((entry) => entry.platform === 'email')?.settings).toMatchObject({ imapPort: '1143', smtpPort: '1025' })
  })

  it('leaves the ports out when they are not set, so the adapter keeps 993 and 587', () => {
    const { configured } = resolvePlatforms(MAILBOX)
    const settings = configured.find((entry) => entry.platform === 'email')?.settings
    expect(settings).toBeDefined()
    expect(settings).not.toHaveProperty('imapPort')
    expect(settings).not.toHaveProperty('smtpPort')
  })
})

describe('the e-mail cursor under the state directory', () => {
  const stateDir = (): string => mkdtempSync(join(tmpdir(), 'email-cursor-'))

  it('gives a restarted adapter the cursor the last one saved', async () => {
    const dir = stateDir()
    await fileEmailCursorStore(dir, 'Bot@Example.test').save({ uidValidity: 7, uid: 42 })
    expect(await fileEmailCursorStore(dir, 'bot@example.test').load()).toEqual({ uidValidity: 7, uid: 42 })
  })

  it('keeps one cursor per mailbox address', async () => {
    const dir = stateDir()
    await fileEmailCursorStore(dir, 'one@example.test').save({ uidValidity: 1, uid: 10 })
    expect(await fileEmailCursorStore(dir, 'two@example.test').load()).toBeUndefined()
  })

  it('refuses a cursor file it did not write, naming the file', async () => {
    const dir = stateDir()
    writeFileSync(join(dir, 'email-cursor.bot_example.test'), '{"uid":"many"}')
    await expect(fileEmailCursorStore(dir, 'bot@example.test').load()).rejects.toThrow(EmailCursorFileError)
    await expect(fileEmailCursorStore(dir, 'bot@example.test').load()).rejects.toThrow(/email-cursor\.bot_example\.test: does not hold integer uidValidity and uid/)
  })

  it('gives the descriptor no store without a state directory', () => {
    expect(emailCursorConfig({ address: 'bot@example.test' }, undefined)).toEqual({})
    expect(emailCursorConfig({ address: 'bot@example.test' }, '  ')).toEqual({})
    expect(emailCursorConfig({ address: 'bot@example.test' }, stateDir()).cursorStore).toBeDefined()
  })
})
