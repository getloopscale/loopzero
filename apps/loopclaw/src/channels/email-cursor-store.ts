import { join } from 'node:path'

import { createFileCredentialStore } from 'loopzero-gateway'
import type { EmailCursor, EmailCursorStore } from 'loopzero-gateway-email'

/** The stored cursor of a watched mailbox is not one LoopClaw wrote: the adapter's connect fails on it. */
export class EmailCursorFileError extends Error {
  readonly path: string

  constructor(path: string, reason: string) {
    super(`${path}: ${reason}; delete the file to take a fresh baseline at the mailbox's next message`)
    this.name = 'EmailCursorFileError'
    this.path = path
  }
}

/** One file per watched mailbox, so two accounts never share a cursor; the key charset is the store's. */
function cursorKey(address: string): string {
  return `email-cursor.${address.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')}`
}

function parseCursor(text: string, path: string): EmailCursor {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new EmailCursorFileError(path, `is not JSON (${error instanceof Error ? error.message : String(error)})`)
  }
  const cursor = value as Partial<EmailCursor> | null
  if (!Number.isSafeInteger(cursor?.uidValidity) || !Number.isSafeInteger(cursor?.uid)) {
    throw new EmailCursorFileError(path, 'does not hold integer uidValidity and uid')
  }
  return { uidValidity: cursor!.uidValidity!, uid: cursor!.uid! }
}

/**
 * Where the e-mail adapter keeps how far it has read the mailbox (OC-17), under the state
 * directory: a restart resumes there, so mail that arrived while LoopClaw was stopped is handed
 * to the trigger once, and mail it already handled is not handed again. The adapter takes a fresh
 * baseline when the mailbox's UIDVALIDITY changed.
 */
export function fileEmailCursorStore(stateDir: string, address: string): EmailCursorStore {
  const store = createFileCredentialStore(stateDir)
  const key = cursorKey(address)
  const path = join(stateDir, key)
  return {
    load: async () => {
      const text = await store.get(key)
      return text === undefined ? undefined : parseCursor(text, path)
    },
    save: (cursor) => store.set(key, JSON.stringify({ uidValidity: cursor.uidValidity, uid: cursor.uid })),
  }
}

/**
 * The `cursorStore` an e-mail platform's descriptor is given: a file under `stateDir`, or nothing
 * without a state directory, where the cursor lives as long as the process and a restart starts
 * at the mailbox's next message.
 */
export function emailCursorConfig(
  settings: Readonly<Record<string, string>>,
  stateDir: string | undefined,
): { readonly cursorStore?: EmailCursorStore } {
  const dir = (stateDir ?? '').trim()
  const address = settings.address
  return dir === '' || address === undefined ? {} : { cursorStore: fileEmailCursorStore(dir, address) }
}
