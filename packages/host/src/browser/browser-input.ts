/** A person's mouse and keyboard as the CDP commands that replay them in a tab. */

/** Keys held while the event happens. */
export interface InputModifiers {
  readonly alt?: boolean
  readonly ctrl?: boolean
  readonly meta?: boolean
  readonly shift?: boolean
}

/** One mouse event. `x` and `y` are CSS pixels of the page's viewport. */
export interface BrowserMouseInput extends InputModifiers {
  readonly type: 'mouse'
  readonly action: 'move' | 'down' | 'up' | 'wheel'
  readonly x: number
  readonly y: number
  /** Omitted ⇒ `left`, for `down` and `up`. */
  readonly button?: 'left' | 'middle' | 'right'
  /** 2 for the second press of a double click. Omitted ⇒ 1. */
  readonly clickCount?: number
  readonly deltaX?: number
  readonly deltaY?: number
}

/** One key event, with the `key` and `code` of a DOM `KeyboardEvent`. */
export interface BrowserKeyInput extends InputModifiers {
  readonly type: 'key'
  readonly action: 'down' | 'up'
  readonly key: string
  readonly code?: string
}

/** Text typed at once, as a paste or an input method writes it. */
export interface BrowserTextInput {
  readonly type: 'text'
  readonly text: string
}

export type BrowserInput = BrowserMouseInput | BrowserKeyInput | BrowserTextInput

export interface CdpCommand {
  readonly method: string
  readonly params: Readonly<Record<string, unknown>>
}

const MOUSE_EVENT = {
  move: 'mouseMoved',
  down: 'mousePressed',
  up: 'mouseReleased',
  wheel: 'mouseWheel',
} as const

const BUTTON_BIT = { left: 1, right: 2, middle: 4 } as const

/** The Windows key codes Chromium needs to act on a key that writes nothing. */
const KEY_CODES: Readonly<Record<string, number>> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
}

function modifierBits({ alt, ctrl, meta, shift }: InputModifiers): number {
  return (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0)
}

/** What a key writes into a field, or `undefined` for a shortcut and for a key that writes nothing. */
function textOf({ key, ctrl, meta, alt }: BrowserKeyInput): string | undefined {
  if (ctrl || meta || alt) return undefined
  if (key === 'Enter') return '\r'
  // A key with a name is ASCII and longer than one character; whatever else arrives is what it writes.
  return /^[\x20-\x7e]{2,}$/.test(key) ? undefined : key
}

function keyCodeOf(key: string): number | undefined {
  if (Object.hasOwn(KEY_CODES, key)) return KEY_CODES[key]
  return /^[a-z0-9 ]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : undefined
}

function keyCommand(input: BrowserKeyInput): CdpCommand {
  const text = input.action === 'down' ? textOf(input) : undefined
  const downType = text === undefined ? 'rawKeyDown' : 'keyDown'
  const keyCode = keyCodeOf(input.key)
  return {
    method: 'Input.dispatchKeyEvent',
    params: {
      type: input.action === 'down' ? downType : 'keyUp',
      key: input.key,
      modifiers: modifierBits(input),
      ...(input.code === undefined ? {} : { code: input.code }),
      ...(text === undefined ? {} : { text }),
      ...(keyCode === undefined ? {} : { windowsVirtualKeyCode: keyCode }),
    },
  }
}

/** Turns input into CDP commands, keeping the buttons that are down so a drag is a drag. */
export function createInputTranslator(): (input: BrowserInput) => CdpCommand {
  let buttons = 0
  const mouseCommand = (input: BrowserMouseInput): CdpCommand => {
    const { action, x, y, button = 'left' } = input
    const presses = action === 'down' || action === 'up'
    if (action === 'down') buttons |= BUTTON_BIT[button]
    if (action === 'up') buttons &= ~BUTTON_BIT[button]
    return {
      method: 'Input.dispatchMouseEvent',
      params: {
        type: MOUSE_EVENT[action],
        x,
        y,
        buttons,
        modifiers: modifierBits(input),
        ...(presses ? { button, clickCount: input.clickCount ?? 1 } : {}),
        ...(action === 'wheel' ? { deltaX: input.deltaX ?? 0, deltaY: input.deltaY ?? 0 } : {}),
      },
    }
  }
  return (input) => {
    if (input.type === 'mouse') return mouseCommand(input)
    if (input.type === 'key') return keyCommand(input)
    return { method: 'Input.insertText', params: { text: input.text } }
  }
}
