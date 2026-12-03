import qrcode from 'qrcode-terminal'

import { descriptorFor } from './platforms.js'

/** The terminal drawing of a pairing QR, a few lines of block characters. */
export function renderQr(qr: string): Promise<string> {
  return new Promise((resolve) => qrcode.generate(qr, { small: true }, resolve))
}

/** A QR sink that writes the drawing, with the instruction, to `write`. WhatsApp reissues the code until it is scanned. */
export function qrWriter(write: (text: string) => void): (qr: string) => void {
  return (qr) => {
    renderQr(qr).then(
      (drawing) => write(`whatsapp: scan this QR with WhatsApp (Settings > Linked devices > Link a device)\n${drawing}`),
      () => write(`whatsapp: scan this QR with WhatsApp (Linked devices): ${qr}`),
    )
  }
}

/** How long a drawn QR is offered: WhatsApp reissues the code about every 20 seconds until it is scanned. */
export const LOGIN_CODE_TTL_MS = 60_000

/** The latest pairing QR of a channel, drawn as text, for the operator console (OC-153). */
export interface LoginCodes {
  /** Take a QR as the adapter issues it; the drawing is kept once it is rendered. */
  record(qr: string): void
  /** The latest drawing, while it is fresher than {@link LOGIN_CODE_TTL_MS}. */
  latest(): { readonly text: string; readonly issuedAt: number } | undefined
}

export function createLoginCodes(now: () => number = Date.now): LoginCodes {
  let held: { readonly text: string; readonly issuedAt: number } | undefined
  return {
    record(qr) {
      const issuedAt = now()
      void renderQr(qr).then(
        (text) => {
          if (held === undefined || held.issuedAt <= issuedAt) held = { text, issuedAt }
        },
        () => undefined,
      )
    },
    latest: () => (held !== undefined && now() - held.issuedAt <= LOGIN_CODE_TTL_MS ? held : undefined),
  }
}

/**
 * Pair a number once: connect the Baileys backend over `sessionDir`, print the QR as WhatsApp reissues
 * it, and resolve true when the session opens (the pairing is then saved in `sessionDir`).
 */
export async function loginWhatsApp(sessionDir: string, write: (text: string) => void, connectTimeoutMs = 120_000): Promise<boolean> {
  const adapter = descriptorFor('whatsapp', { sessionDir }).create({ sessionDir }, { onQr: qrWriter(write), connectTimeoutMs })
  try {
    return await adapter.connect()
  } finally {
    await adapter.disconnect()
  }
}
