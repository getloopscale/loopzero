/**
 * Who started a turn, when it was not the owner. A routine and a teammate write into the same
 * conversation as the owner, so the message itself says where it came from.
 */
export interface Origin {
  kind: 'routine' | 'bot'
  name: string
}

const MARK = /^<started-by kind="(routine|bot)" name="([^"\n]*)" \/>\n/

export function markOrigin(origin: Origin, text: string): string {
  return `<started-by kind="${origin.kind}" name="${origin.name.replace(/["\n]/g, "'")}" />\n${text}`
}

export function readOrigin(text: string): { origin?: Origin; text: string } {
  const found = MARK.exec(text)
  if (found === null) return { text }
  const [mark, kind, name] = found
  return {
    origin: { kind: kind === 'routine' ? 'routine' : 'bot', name: name ?? '' },
    text: text.slice(mark.length),
  }
}
