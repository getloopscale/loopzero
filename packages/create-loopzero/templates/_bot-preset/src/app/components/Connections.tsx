import { Button, FormField, Input, MCPServerCard, Switch } from 'loopzero-ui'
import { type ReactNode, useId } from 'react'

import type { BotRow, BotView } from '../../shared/bots'
import { useSend } from '../hooks/use-send'
import { api } from '../lib/api'
import { Computer } from './Computer'
import { Problem } from './Problem'
import { ScrollRegion } from './ScrollRegion'

type Call = (target: string, method: string, body?: unknown) => Promise<void>

/** What the bot can reach outside this app. */
export function Connections({
  row,
  bot,
  onChange,
}: {
  row: BotRow
  bot: BotView
  onChange: () => Promise<void>
}) {
  const path = `/bots/${bot.handle}`
  const call: Call = async (target, method, body) => {
    await api(target, method, body)
    await onChange()
  }
  return (
    <ScrollRegion label="Connections">
      <Apps bot={bot} path={`${path}/apps`} call={call} />
      <Computer
        name={row.profile.name}
        on={bot.browser}
        path={`${path}/browser`}
        onChange={(on) => call(`${path}/browser`, 'PUT', { on })}
      />
      <Telegram bot={bot} path={`${path}/telegram`} call={call} />
    </ScrollRegion>
  )
}

function Apps({ bot, path, call }: { bot: BotView; path: string; call: Call }) {
  return (
    <section aria-label="Apps" className="grid gap-4">
      <div>
        <h3 className="font-medium">Apps</h3>
        <p className="text-muted-foreground text-sm">
          Any app with an MCP address, such as your issue tracker or your notes.
        </p>
      </div>
      {bot.apps.map((app) => (
        <div key={app.id} className="grid gap-2">
          <MCPServerCard
            server={{ ...app, endpoint: app.url, status: 'connected' }}
            onRestart={(id) => call(`${path}/${id}`, 'POST')}
            onDisconnect={(id) => call(`${path}/${id}`, 'DELETE')}
          />
          <AskSwitch
            asks={app.asks}
            app={app.name}
            onChange={(asks) => call(`${path}/${app.id}`, 'PATCH', { asks })}
          />
        </div>
      ))}
      <SendForm
        action="Connect"
        onSend={(field) =>
          call(path, 'POST', { name: field('name'), url: field('url'), token: field('token') })
        }
      >
        <Field name="name" label="Name" required />
        <Field name="url" label="MCP address" type="url" placeholder="https://" required />
        <Field
          name="token"
          label="Access token"
          type="password"
          hint="Only if the app asks for one. It stays on this computer."
        />
      </SendForm>
    </section>
  )
}

function AskSwitch({
  app,
  asks,
  onChange,
}: {
  app: string
  asks: boolean
  onChange: (asks: boolean) => Promise<void>
}) {
  const id = useId()
  const { busy, error, run } = useSend()
  return (
    <div className="relative grid gap-1 px-1 text-sm">
      <div className="flex items-center justify-between gap-4">
        <label htmlFor={id}>Ask me before every use of {app}</label>
        <Switch
          id={id}
          checked={asks}
          disabled={busy}
          onCheckedChange={(next) => void run(() => onChange(next))}
        />
      </div>
      <Problem>{error}</Problem>
    </div>
  )
}

function Telegram({ bot, path, call }: { bot: BotView; path: string; call: Call }) {
  const { telegram } = bot
  const { busy, error, run } = useSend()
  return (
    <section aria-label="Telegram" className="grid gap-4 border-border border-t pt-6">
      <div>
        <h3 className="font-medium">Telegram</h3>
        <p className="text-muted-foreground text-sm">{telegramState(bot)}</p>
      </div>
      {telegram === undefined ? (
        <SendForm
          action="Connect"
          onSend={(field) => call(path, 'PUT', { token: field('token'), ownerId: '' })}
        >
          <Field
            name="token"
            label="Bot token"
            type="password"
            hint="In Telegram, write /newbot to @BotFather. It gives you the token."
            required
          />
        </SendForm>
      ) : (
        <>
          {telegram.ownerId === '' ? (
            <SendForm
              action="Save"
              onSend={(field) => call(path, 'PATCH', { ownerId: field('ownerId') })}
            >
              <Field name="ownerId" label="Your Telegram id" inputMode="numeric" required />
            </SendForm>
          ) : null}
          <div className="grid justify-items-start gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => void run(() => call(path, 'DELETE'))}
            >
              Disconnect
            </Button>
            <Problem>{error}</Problem>
          </div>
        </>
      )}
    </section>
  )
}

function telegramState({ telegram }: BotView): string {
  if (telegram === undefined) return 'Talk to this bot from your phone, and get its reports there.'
  if (!telegram.open) return 'Telegram refused the token. Disconnect and connect again.'
  if (telegram.ownerId === '') {
    return 'Write anything to your bot in Telegram. It answers with your id: write it here.'
  }
  return 'Connected. The bot answers only you, and sends you what its routines find.'
}

/** A few fields and a button. What was typed goes away only when it was accepted. */
function SendForm({
  action,
  onSend,
  children,
}: {
  action: string
  onSend: (field: (name: string) => string) => Promise<void>
  children: ReactNode
}) {
  const { busy, error, run } = useSend()
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        const form = event.currentTarget
        const values = new FormData(form)
        const field = (name: string) => String(values.get(name) ?? '')
        void run(() => onSend(field)).then((sent) => {
          if (sent) form.reset()
        })
      }}
    >
      {children}
      <Problem>{error}</Problem>
      <Button type="submit" size="sm" className="justify-self-start" disabled={busy}>
        {busy ? 'One moment…' : action}
      </Button>
    </form>
  )
}

function Field({
  label,
  hint,
  required = false,
  ...input
}: {
  name: string
  label: string
  hint?: string
  type?: 'text' | 'url' | 'password'
  inputMode?: 'numeric'
  placeholder?: string
  required?: boolean
}) {
  return (
    <FormField>
      <FormField.Label required={required}>{label}</FormField.Label>
      <FormField.Control>
        <Input {...input} required={required} autoComplete="off" />
      </FormField.Control>
      {hint === undefined ? null : <FormField.Hint>{hint}</FormField.Hint>}
    </FormField>
  )
}
