import { createHmac } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  createTelegramMiniAppSignIn,
  openBrowserSessionStore,
  signTelegramInitData,
  verifyTelegramInitData,
} from '../../src/browser-access/index.js'

const BOT_TOKEN = '123456789:AAE-test-bot-token-value-0123456789'
const NOW_SECONDS = 1_790_000_000
const now = (): number => NOW_SECONDS * 1000
const OWNER = { id: 111222333, first_name: 'Ada', username: 'ada' }

/**
 * Telegram's own recipe, written out here from "Validating data received via the Mini App"
 * (core.telegram.org/bots/webapps, read 2026-12-01) rather than through the code under test:
 * secret_key = HMAC_SHA256(<bot_token>, "WebAppData"); hash = hex(HMAC_SHA256(data_check_string, secret_key)),
 * data_check_string = the fields sorted by key, `key=value`, joined by "\n".
 */
function signLikeTelegram(fields: Record<string, string>, botToken = BOT_TOKEN): string {
  // eslint-disable-next-line sonarjs/hardcoded-secret-signatures -- Telegram's published constant, not a secret
  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest()
  const dataCheckString = Object.keys(fields)
    .sort((a, b) => (a < b ? -1 : 1))
    .map((key) => `${key}=${fields[key]}`)
    .join('\n')
  const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}

const fieldsFor = (user: object = OWNER, authDate = NOW_SECONDS - 10): Record<string, string> => ({
  query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
  user: JSON.stringify(user),
  auth_date: String(authDate),
  // Bot API 8.0 adds an Ed25519 `signature`; it is a received field, so the HMAC covers it too.
  signature: 'c2lnbmF0dXJlLW9mLXRoZS10aGlyZC1wYXJ0eS1jaGVjaw',
})

describe('verifyTelegramInitData', () => {
  it('accepts initData signed with the bot token as Telegram signs it, and reads the user', () => {
    const check = verifyTelegramInitData(signLikeTelegram(fieldsFor()), BOT_TOKEN, { now })
    expect(check).toMatchObject({
      ok: true,
      data: { user: { id: '111222333', username: 'ada' }, authDate: NOW_SECONDS - 10 },
    })
  })

  it("signs the same way the check verifies (the helper agrees with Telegram's recipe)", () => {
    const fields = fieldsFor()
    expect(new URLSearchParams(signTelegramInitData(fields, BOT_TOKEN)).get('hash')).toBe(
      new URLSearchParams(signLikeTelegram(fields)).get('hash'),
    )
  })

  it('refuses initData whose user was changed after signing', () => {
    const params = new URLSearchParams(signLikeTelegram(fieldsFor()))
    params.set('user', JSON.stringify({ ...OWNER, id: 999 }))
    expect(verifyTelegramInitData(params.toString(), BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'bad_hash',
    })
  })

  it('refuses initData with a field added after signing', () => {
    const tampered = `${signLikeTelegram(fieldsFor())}&start_param=admin`
    expect(verifyTelegramInitData(tampered, BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'bad_hash',
    })
  })

  it("refuses initData signed with another bot's token", () => {
    const other = signLikeTelegram(fieldsFor(), '987654321:AAE-another-bot-token-0123456789')
    expect(verifyTelegramInitData(other, BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'bad_hash',
    })
  })

  it('refuses initData with no hash, or a hash that is not 64 hex digits', () => {
    const params = new URLSearchParams(signLikeTelegram(fieldsFor()))
    params.delete('hash')
    expect(verifyTelegramInitData(params.toString(), BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'missing_hash',
    })
    params.set('hash', 'abc')
    expect(verifyTelegramInitData(params.toString(), BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'bad_hash',
    })
  })

  it('refuses a stale auth_date, older than the maximum age', () => {
    const old = signLikeTelegram(fieldsFor(OWNER, NOW_SECONDS - 301))
    expect(verifyTelegramInitData(old, BOT_TOKEN, { now })).toEqual({ ok: false, reason: 'stale' })
    expect(verifyTelegramInitData(old, BOT_TOKEN, { now, maxAgeSeconds: 600 }).ok).toBe(true)
  })

  it('refuses an auth_date from the future beyond the clock skew', () => {
    const ahead = signLikeTelegram(fieldsFor(OWNER, NOW_SECONDS + 120))
    expect(verifyTelegramInitData(ahead, BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'from_the_future',
    })
  })

  it('refuses a repeated key and an empty or oversized body as malformed', () => {
    const repeated = `${signLikeTelegram(fieldsFor())}&auth_date=1`
    expect(verifyTelegramInitData(repeated, BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(verifyTelegramInitData('', BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(verifyTelegramInitData('a'.repeat(9000), BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('refuses signed data with no usable user', () => {
    const fields = fieldsFor()
    delete (fields as Record<string, string | undefined>).user
    expect(verifyTelegramInitData(signLikeTelegram(fields), BOT_TOKEN, { now })).toEqual({
      ok: false,
      reason: 'missing_user',
    })
  })

  it('throws on a value that cannot be a bot token, without quoting it', () => {
    expect(() => verifyTelegramInitData('x=1', 'telegram-token-value', { now })).toThrow(
      /not a Telegram bot token/,
    )
    expect(() => verifyTelegramInitData('x=1', 'telegram-token-value', { now })).not.toThrow(
      /telegram-token-value/,
    )
  })
})

describe('createTelegramMiniAppSignIn', () => {
  const setup = () => {
    const sessions = openBrowserSessionStore({
      file: join(mkdtempSync(join(tmpdir(), 'mini-app-')), 'browser-sessions.json'),
      now,
    })
    const signIn = createTelegramMiniAppSignIn({
      botToken: BOT_TOKEN,
      sessions,
      isOwner: (id) => id === '111222333',
      now,
    })
    return { sessions, signIn }
  }

  it('issues a telegram session to an owner, for that user', async () => {
    const { sessions, signIn } = setup()
    const result = await signIn.signIn(signLikeTelegram(fieldsFor()))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(sessions.verify(result.credential)).toMatchObject({
      kind: 'telegram',
      subject: '111222333',
      label: 'Telegram @ada (111222333)',
    })
  })

  it('refuses a Telegram user who is not an owner, naming the id to add', async () => {
    const { sessions, signIn } = setup()
    const result = await signIn.signIn(signLikeTelegram(fieldsFor({ id: 444, first_name: 'Eve' })))
    expect(result).toEqual({ ok: false, reason: 'not_owner', userId: '444' })
    expect(sessions.list()).toEqual([])
  })

  it('refuses the same signed initData a second time', async () => {
    const { signIn } = setup()
    const initData = signLikeTelegram(fieldsFor())
    expect((await signIn.signIn(initData)).ok).toBe(true)
    expect(await signIn.signIn(initData)).toEqual({ ok: false, reason: 'replayed' })
  })

  it('refuses tampered initData before looking at the owner list', async () => {
    const { signIn } = setup()
    const params = new URLSearchParams(signLikeTelegram(fieldsFor({ id: 444 })))
    params.set('user', JSON.stringify(OWNER))
    expect(await signIn.signIn(params.toString())).toEqual({ ok: false, reason: 'bad_hash' })
  })
})
