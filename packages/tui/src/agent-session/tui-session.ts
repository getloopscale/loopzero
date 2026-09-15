import { randomUUID } from 'node:crypto'

import { resolveEffectiveConfig, type ReasoningEffort } from '@loopcode/agent/config'
import type { AttachedImage } from '@loopcode/agent/context'

import { loadOrCreateSessionId } from '../persistence/index.js'
import { workingDirectory } from '../working-directory.js'

export interface TuiSession {
  cfg: () => ReturnType<typeof resolveEffectiveConfig>
  reloadConfig: () => void

  effort: () => ReasoningEffort
  setEffort: (e: ReasoningEffort) => void

  session: () => string
  setSession: (id: string) => void

  takeImages: () => AttachedImage[] | undefined
  attachImages: (imgs: AttachedImage[] | undefined) => void

  takeModel: () => string | undefined
  setModel: (m: string | undefined) => void

  sessionModel: () => string | undefined
  setSessionModel: (m: string | undefined) => void
}

export interface SessionOptions {
  readonly cwd?: string
  readonly sessionPointer: string
  /**
   * Whether to READ the pointer. It is written either way, so a later `--continue` can find the
   * session; reading it is what makes this launch inherit the previous conversation.
   */
  readonly resume?: boolean
  readonly loadSession?: (pointer: string, fresh: () => string) => string
  readonly loadConfig?: typeof resolveEffectiveConfig
}

export function createTuiSession(opts: SessionOptions): TuiSession {
  const loadConfig = opts.loadConfig ?? resolveEffectiveConfig
  const loadSession = opts.loadSession ?? loadOrCreateSessionId
  const cwd = opts.cwd ?? workingDirectory()

  let cfg = loadConfig({ cwd })
  let effort: ReasoningEffort = cfg.reasoning_effort
  const freshSession = () => `tui-${randomUUID()}`
  let session = opts.resume === true ? loadSession(opts.sessionPointer, freshSession) : freshSession()
  let images: AttachedImage[] | undefined
  let model: string | undefined
  let fixedModel: string | undefined

  return {
    cfg: () => cfg,
    reloadConfig: () => {
      cfg = loadConfig({ cwd })
      effort = cfg.reasoning_effort
    },
    effort: () => effort,
    setEffort: (e) => {
      effort = e
    },
    session: () => session,
    setSession: (id) => {
      session = id
    },
    takeImages: () => {
      const current = images
      images = undefined
      return current
    },
    attachImages: (imgs) => {
      images = imgs
    },
    takeModel: () => {
      const current = model
      model = undefined
      return current ?? fixedModel
    },
    sessionModel: () => fixedModel,
    setSessionModel: (m) => {
      fixedModel = m
    },
    setModel: (m) => {
      model = m
    },
  }
}
