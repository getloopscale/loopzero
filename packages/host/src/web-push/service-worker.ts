export interface WebPushServiceWorkerOptions {
  /** The title of a push that names none, or that is not JSON. */
  readonly defaultTitle: string
}

/**
 * The source of a service worker that shows the notifications `createWebPush` sends. Serve it as
 * `text/javascript` from a path inside the page's directory (`/app/push-worker.js` registers with
 * scope `/app/`) and register it from the page. A push shows the message's title, body and tag. A
 * click focuses an open page of the scope and navigates it to the message's `url`, or opens one; a
 * `url` outside the worker's origin and scope leads to the scope itself.
 */
export function webPushServiceWorker(options: WebPushServiceWorkerOptions): string {
  return `'use strict'
const DEFAULT_TITLE = ${JSON.stringify(options.defaultTitle)}
const SCOPE = new URL(self.registration.scope)
const SCOPE_PATH = SCOPE.pathname.endsWith('/') ? SCOPE.pathname : SCOPE.pathname + '/'

function inScope(url) {
  return url.origin === SCOPE.origin && (url.pathname === SCOPE_PATH.slice(0, -1) || url.pathname.startsWith(SCOPE_PATH))
}

function targetOf(value) {
  if (typeof value !== 'string' || value === '') return SCOPE
  try {
    const url = new URL(value, SCOPE)
    return inScope(url) ? url : SCOPE
  } catch (error) {
    return SCOPE
  }
}

self.addEventListener('push', (event) => {
  let data = {}
  if (event.data) {
    try {
      data = event.data.json() || {}
    } catch (error) {
      data = { body: event.data.text() }
    }
  }
  const tag = typeof data.tag === 'string' && data.tag !== '' ? data.tag : undefined
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    renotify: tag !== undefined && data.renotify === true,
    data: { url: typeof data.url === 'string' ? data.url : '' },
  }
  if (tag !== undefined) options.tag = tag
  const title = typeof data.title === 'string' && data.title !== '' ? data.title : DEFAULT_TITLE
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = targetOf(event.notification.data && event.notification.data.url)
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      let open
      for (const client of clients) {
        let url
        try {
          url = new URL(client.url)
        } catch (error) {
          continue
        }
        if (!inScope(url)) continue
        if (open === undefined || url.pathname === target.pathname) open = client
      }
      if (open === undefined) return self.clients.openWindow(target.href)
      return open
        .navigate(target.href)
        .then((navigated) => (navigated || open).focus())
        .catch(() => self.clients.openWindow(target.href))
    }),
  )
})
`
}
