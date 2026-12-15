import type { NewCard } from './card.js'
import type { BoardEngine } from './engine.js'

/** A delivery, read by a source into what becomes a card. */
export interface IntakeEvent<Payload = unknown> {
  /** Such as `issues.opened`. */
  readonly name: string
  /** The card to open. Its `key` makes a repeated delivery the same card. */
  readonly card: NewCard & { readonly key: string }
  readonly payload: Payload
}

export interface IntakeRoute<Key extends string = string, Payload = unknown> {
  /** The event's name, or several. */
  readonly on: string | readonly string[]
  readonly when?: (event: IntakeEvent<Payload>) => boolean
  /** The phase the card starts in. */
  readonly target: Key
}

/** What `defineWebhook` gives its handler, as far as an intake reads it. */
export interface IntakeDelivery {
  readonly request: Request
  readonly rawBody: string
}

/** Reads a delivery, or `undefined` for one that cannot be a card. */
export type IntakeSource<Payload = unknown> = (
  delivery: IntakeDelivery,
) => IntakeEvent<Payload> | undefined

/** Deliveries with this name, for which `when` holds, open a card in `target`. */
export function intakeRoute<const Key extends string, Payload = GitHubPayload>(
  route: IntakeRoute<Key, Payload>,
): IntakeRoute<Key, Payload> {
  return route
}

/** The fields of GitHub's `issues` and `pull_request` deliveries that an intake reads. */
export interface GitHubPayload {
  readonly action?: string
  readonly issue?: GitHubItem
  readonly pull_request?: GitHubItem
  readonly repository?: { readonly full_name: string }
  readonly sender?: { readonly login: string }
}

export interface GitHubItem {
  readonly title: string
  readonly body: string | null
  readonly html_url: string
  readonly user?: { readonly login: string } | null
  readonly labels?: readonly { readonly name: string }[]
}

/** Issues and pull requests, named as in `issues.opened`. One card for each, whatever happens to it. */
export const githubSource: IntakeSource<GitHubPayload> = ({ request, rawBody }) => {
  const event = request.headers.get('x-github-event')
  if (event !== 'issues' && event !== 'pull_request') return undefined
  const payload = JSON.parse(rawBody) as GitHubPayload
  const item = payload.issue ?? payload.pull_request
  if (item === undefined || payload.action === undefined) return undefined
  const { title, body, html_url: url } = item
  return {
    name: `${event}.${payload.action}`,
    card: { key: url, title, url, ...(body === null ? {} : { body }) },
    payload,
  }
}

export interface IntakeOptions<Key extends string = string, Payload = unknown> {
  readonly source: IntakeSource<Payload>
  /** The first that matches decides. */
  readonly routes: readonly IntakeRoute<Key, Payload>[]
}

/**
 * The `handler` of a `defineWebhook`, whose `verify` has checked the sender by then. It answers with the
 * card's id, and with 204 when no route wants the delivery.
 */
export function createIntake<Key extends string, Payload>(
  engine: Pick<BoardEngine<Key>, 'addCard'>,
  { source, routes }: IntakeOptions<Key, Payload>,
): (delivery: IntakeDelivery) => Promise<Response> {
  return async (delivery) => {
    const event = source(delivery)
    const route =
      event &&
      routes.find(({ on, when }) => [on].flat().includes(event.name) && (when?.(event) ?? true))
    if (event === undefined || route === undefined) return new Response(null, { status: 204 })
    const { card, created } = await engine.addCard({ ...event.card, phase: route.target })
    return Response.json({ cardId: card.id, created }, { status: created ? 201 : 200 })
  }
}
