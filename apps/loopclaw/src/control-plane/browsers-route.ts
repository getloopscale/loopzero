import { type BrowserAccess, browserAccessAdminRoute } from 'loopzero-host/browser-access'
import { bearerCheck } from 'loopzero-http/guards'

import type { PartialHandler } from './http-dispatch.js'

/** Where the owner lists, approves and revokes browsers (OC-129), behind the control token. */
export const BROWSERS_PATH = '/control/browsers'

/**
 * `/control/browsers` ahead of `next` when both a control token and browser access exist; otherwise
 * `next` alone. The gate is the control token only: a browser session never reaches it.
 */
export function browsersFirst(
  token: string | undefined,
  access: BrowserAccess | undefined,
  next: PartialHandler | undefined,
): PartialHandler | undefined {
  if (token === undefined || access === undefined) return next
  const accepts = bearerCheck(token)
  const admin = browserAccessAdminRoute(access, {
    path: BROWSERS_PATH,
    authorize: (request) => accepts(request.headers.get('authorization') ?? undefined),
  })
  return async (request) => (await admin(request)) ?? next?.(request)
}
