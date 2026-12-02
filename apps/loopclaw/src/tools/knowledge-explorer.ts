import type { BrowserAccess } from 'loopzero-host/browser-access'
import { knowledgeRoutes, type KnowledgeScribe } from 'loopzero-agents/tools'
import { bearerCheck } from 'loopzero-http/guards'

import type { HttpHandler, PartialHandler } from '../control-plane/http-dispatch.js'
import { WEBCHAT_ROUTE } from '../webchat/paths.js'
import type { KnowledgeSettings } from './knowledge-settings.js'

/** The knowledge explorer and its JSON routes behind the control token (OC-121). */
export const KNOWLEDGE_CONTROL_PATH = '/control/knowledge'
/** The same explorer under `/webchat`, so a paired browser's session cookie reaches it. */
export const KNOWLEDGE_WEBCHAT_PATH = `${WEBCHAT_ROUTE}/knowledge`

/**
 * `/control/knowledge` ahead of `next`: the explorer page, the entity, timeline and checkpoint
 * routes, and the scribe switch, each with the control token. Without a token or with knowledge
 * off, just `next` (the path then falls through to the router's 404).
 */
export function knowledgeFirst(
  token: string | undefined,
  settings: KnowledgeSettings | undefined,
  scribe: KnowledgeScribe | undefined,
  next: PartialHandler | undefined,
): PartialHandler | undefined {
  if (token === undefined || settings === undefined) return next
  const accepts = bearerCheck(token)
  const routes = knowledgeRoutes({
    store: settings.store,
    path: KNOWLEDGE_CONTROL_PATH,
    checkpoints: settings.checkpoints,
    ...(scribe === undefined ? {} : { scribe }),
    ...(settings.index === undefined ? {} : { index: settings.index }),
    authorize: (request) => accepts(request.headers.get('authorization') ?? undefined),
  })
  return async (request) => (await routes(request)) ?? next?.(request)
}

/**
 * `/webchat/knowledge` ahead of WebChat: the same explorer for a browser holding a paired session,
 * or a request with the control token. The scribe switch takes a JSON body only, so a cross-site
 * form cannot turn it. Without WebChat or with knowledge off, WebChat as it is.
 */
export function withKnowledgeExplorer(
  webchat: HttpHandler | undefined,
  settings: KnowledgeSettings | undefined,
  scribe: KnowledgeScribe | undefined,
  access: Pick<BrowserAccess, 'sessionOf'> | undefined,
  token: string | undefined,
): HttpHandler | undefined {
  if (webchat === undefined || settings === undefined) return webchat
  const accepts = token === undefined ? () => false : bearerCheck(token)
  const routes = knowledgeRoutes({
    store: settings.store,
    path: KNOWLEDGE_WEBCHAT_PATH,
    checkpoints: settings.checkpoints,
    ...(scribe === undefined ? {} : { scribe }),
    ...(settings.index === undefined ? {} : { index: settings.index }),
    authorize: (request) =>
      accepts(request.headers.get('authorization') ?? undefined) || access?.sessionOf(request) !== undefined,
  })
  return async (request) => (await routes(request)) ?? webchat(request)
}
