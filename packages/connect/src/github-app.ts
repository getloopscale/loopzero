import { ConnectionProviderError } from './errors.js'
import { requestJson } from './provider.js'
import type { McpClient } from './sign-in.js'

export interface GitHubAppOptions {
  /** Unique on GitHub. The person can change it on GitHub's page. */
  readonly name: string
  readonly homepage: string
  /** Where GitHub returns with the `code` that {@link createGitHubApp} takes. */
  readonly redirectUrl: string
  /** The redirect URI of the sign-in, `<base>/<provider>/callback` of `createConnectHandler`. */
  readonly callbackUrl: string
  /** Where GitHub sends the person after they choose the repositories, such as `<base>/<provider>/start`. */
  readonly setupUrl?: string
  /** Such as `{ contents: 'write', pull_requests: 'write' }`. */
  readonly permissions: Readonly<Record<string, 'read' | 'write' | 'admin'>>
  /** Comes back with the `code`. Compare it, so that nobody can hand the person an app of their own. */
  readonly state: string
  /** Create it under this organization, in place of the person's account. */
  readonly organization?: string
}

/**
 * A form that creates a GitHub App for this installation: `POST` the field `manifest` to `action` from the
 * browser. GitHub has no automatic registration, and this spares the person from copying a client id and a
 * secret.
 */
export function githubAppForm(options: GitHubAppOptions): { action: string; manifest: string } {
  const { organization, setupUrl } = options
  const owner = organization ? `organizations/${encodeURIComponent(organization)}/` : ''
  const action = new URL(`https://github.com/${owner}settings/apps/new`)
  action.searchParams.set('state', options.state)
  const manifest = {
    name: options.name,
    url: options.homepage,
    redirect_url: options.redirectUrl,
    callback_urls: [options.callbackUrl],
    ...(setupUrl === undefined ? {} : { setup_url: setupUrl }),
    public: false,
    default_permissions: options.permissions,
  }
  return { action: action.href, manifest: JSON.stringify(manifest) }
}

/**
 * Exchange the `code` GitHub returned with. Keep `client` for `mcpProvider`, and send the person to
 * `installUrl`, where they choose the repositories the app reaches.
 */
export async function createGitHubApp(
  code: string,
  options: { readonly fetch?: typeof fetch } = {},
): Promise<{ client: McpClient; installUrl: string }> {
  const url = `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'loopzero-connect' }
  const app = await requestJson('github', options.fetch ?? fetch, url, { method: 'POST', headers })
  const { client_id: id, client_secret: secret, html_url: page } = app
  if (typeof id !== 'string' || typeof secret !== 'string' || typeof page !== 'string') {
    throw new ConnectionProviderError('github', 'no_client')
  }
  return { client: { id, secret }, installUrl: `${page}/installations/new` }
}
