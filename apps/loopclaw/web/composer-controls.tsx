import { useI18n } from 'loopzero-ui'
import { Button } from 'loopzero-ui/button'
import { NativeSelect } from 'loopzero-ui/native-select'
import { type ChangeEvent, useCallback, useRef, useState } from 'react'

/** What the server offers the composer (`GET /webchat/overview`, getloopscale/loopzero#56). */
export interface ComposerOffer {
  readonly models: readonly string[]
  readonly efforts: readonly string[]
  readonly contextWindows: Readonly<Record<string, number>>
  /** The permission modes (#56, #77), for an owner's browser on an instance with a shell; empty otherwise. */
  readonly permissions?: readonly string[]
  /** The mode a chat starts in: `default`. */
  readonly permission?: string
  /** What `default` means on this instance: `ask` or `full`. */
  readonly instancePermission?: string
  /** Whether the owner may dictate into the composer (#76). */
  readonly dictation?: boolean
}

/** The label of each permission mode the server may offer. */
const PERMISSION_LABELS: Readonly<Record<string, string>> = {
  'read-only': 'composer.permissionReadOnly',
  ask: 'composer.permissionAsk',
  'auto-review': 'composer.permissionAutoReview',
  full: 'composer.permissionFull',
}

/** One file of the next message, read in the browser. */
export interface PickedFile {
  readonly name: string
  readonly type: string
  /** The bytes in base64. */
  readonly data: string
}

/** The largest file the server takes, decoded (`src/webchat/composer.ts`). */
const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_FILES = 5

/** What the type of a file the browser did not name is taken to be, by its extension. */
function typeOf(file: File): string {
  if (file.type !== '') return file.type
  return /\.(md|txt|csv|log|ts|js|py|json|ya?ml|sh)$/i.test(file.name)
    ? 'text/plain'
    : 'application/octet-stream'
}

function readFile(file: File): Promise<PickedFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve({ name: file.name, type: typeOf(file), data: url.slice(url.indexOf(',') + 1) })
    }
    reader.onerror = () => reject(reader.error ?? new Error(`${file.name} could not be read`))
    reader.readAsDataURL(file)
  })
}

/** The composer's picks: the files of the next message, and the model and effort the chat keeps. */
export function useComposerPicks() {
  const [files, setFiles] = useState<PickedFile[]>([])
  const [model, setModel] = useState<string>()
  const [effort, setEffort] = useState<string>()
  const [permission, setPermission] = useState<string>()
  const [refusal, setRefusal] = useState<string>()
  const add = useCallback(async (list: FileList | null): Promise<void> => {
    const picked = [...(list ?? [])]
    const tooBig = picked.find((file) => file.size > MAX_FILE_BYTES)
    if (tooBig !== undefined) {
      setRefusal(tooBig.name)
      return
    }
    setRefusal(undefined)
    const read = await Promise.all(picked.map(readFile))
    setFiles((held) => [...held, ...read].slice(0, MAX_FILES))
  }, [])
  /** The `composer` a post carries, or `undefined` when nothing was picked. */
  const body = (): Record<string, unknown> | undefined => {
    const composer = {
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(permission === undefined ? {} : { permission }),
      ...(files.length === 0 ? {} : { attachments: files }),
    }
    return Object.keys(composer).length === 0 ? undefined : composer
  }
  return {
    files,
    model,
    effort,
    permission,
    refusal,
    setPermission,
    setModel,
    setEffort,
    add,
    remove: (index: number) => setFiles((held) => held.filter((_file, at) => at !== index)),
    clearFiles: () => setFiles([]),
    body,
  }
}

export type ComposerPicks = ReturnType<typeof useComposerPicks>

/** Tokens in a short form: 950, 17.9k, 1M. */
export function shortTokens(count: number): string {
  if (count < 1000) return String(count)
  if (count < 1_000_000)
    return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

/**
 * The composer's controls: attach files, pick the model and the effort, and the chat's context use
 * (the last reply's tokens, of the model's window when it is known).
 */
export function ComposerControls({
  offer,
  picks,
  defaultModel,
  contextTokens,
}: {
  readonly offer: ComposerOffer
  readonly picks: ComposerPicks
  readonly defaultModel: string | undefined
  readonly contextTokens: number | undefined
}) {
  const { t } = useI18n()
  const input = useRef<HTMLInputElement>(null)
  const model = picks.model ?? defaultModel
  const window = model === undefined ? undefined : offer.contextWindows[model]
  return (
    <div className="claw-composer-controls">
      <Button
        variant="ghost"
        size="icon"
        type="button"
        aria-label={t('composer.attach')}
        onClick={() => input.current?.click()}
      >
        +
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label={t('composer.attach')}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          void picks.add(event.target.files)
          event.target.value = ''
        }}
      />
      {offer.models.length > 1 ? (
        <NativeSelect
          size="sm"
          aria-label={t('composer.model')}
          value={model}
          onChange={(event) => picks.setModel(event.target.value)}
        >
          {offer.models.map((name) => (
            <option key={name} value={name}>
              {name.slice(name.lastIndexOf('/') + 1)}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      {offer.efforts.length > 0 ? (
        <NativeSelect
          size="sm"
          aria-label={t('composer.effort')}
          value={picks.effort ?? ''}
          onChange={(event) =>
            picks.setEffort(event.target.value === '' ? undefined : event.target.value)
          }
        >
          <option value="">{t('composer.effortDefault')}</option>
          {offer.efforts.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      {(offer.permissions ?? []).length > 0 ? (
        <NativeSelect
          size="sm"
          aria-label={t('composer.permission')}
          value={picks.permission ?? offer.permission ?? 'default'}
          onChange={(event) => picks.setPermission(event.target.value)}
        >
          {(offer.permissions ?? []).map((mode) => (
            <option key={mode} value={mode}>
              {mode === 'default'
                ? t('composer.permissionDefault', {
                    mode: t(PERMISSION_LABELS[offer.instancePermission ?? 'ask'] ?? 'composer.permissionAsk'),
                  })
                : t(PERMISSION_LABELS[mode] ?? mode)}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      {contextTokens === undefined ? null : (
        <span className="claw-context" title={t('composer.context')}>
          {window === undefined
            ? shortTokens(contextTokens)
            : `${shortTokens(contextTokens)} / ${shortTokens(window)}`}
        </span>
      )}
    </div>
  )
}

/** The files of the next message, each with a way to take it out. */
export function PickedFiles({ picks }: { readonly picks: ComposerPicks }) {
  const { t } = useI18n()
  if (picks.files.length === 0 && picks.refusal === undefined) return null
  return (
    <div className="claw-picked">
      {picks.files.map((file, index) => (
        <span key={`${file.name}-${String(index)}`} className="claw-picked-file">
          {file.name}
          <Button
            variant="ghost"
            size="icon"
            type="button"
            aria-label={`${t('composer.remove')} ${file.name}`}
            onClick={() => picks.remove(index)}
          >
            ×
          </Button>
        </span>
      ))}
      {picks.refusal === undefined ? null : (
        <span role="alert" className="claw-turn-error">
          {t('composer.tooBig')} {picks.refusal}
        </span>
      )}
    </div>
  )
}
