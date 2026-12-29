import { describe, expect, it } from 'vitest'

import { ConnectionProviderError, createGitHubApp, githubAppForm } from '../src/index.js'

describe('a GitHub App the owner creates with one click', () => {
  it('gives the form the page has to send', () => {
    const form = githubAppForm({
      name: 'My bots',
      homepage: 'https://app.example',
      redirectUrl: 'https://app.example/github/created',
      callbackUrl: 'https://app.example/connect/github/callback',
      setupUrl: 'https://app.example/connect/github/start',
      permissions: { contents: 'write', pull_requests: 'write' },
      state: 'a b',
    })
    expect(form.action).toBe('https://github.com/settings/apps/new?state=a+b')
    expect(JSON.parse(form.manifest)).toEqual({
      name: 'My bots',
      url: 'https://app.example',
      redirect_url: 'https://app.example/github/created',
      callback_urls: ['https://app.example/connect/github/callback'],
      setup_url: 'https://app.example/connect/github/start',
      public: false,
      default_permissions: { contents: 'write', pull_requests: 'write' },
    })
  })

  it('exchanges the code for the client, and says where to choose the repositories', async () => {
    const asked: string[] = []
    const fetcher = (async (url: string) => {
      asked.push(url)
      return Response.json(
        {
          client_id: 'Iv1.a',
          client_secret: 'shh',
          html_url: 'https://github.com/apps/my-bots',
          pem: 'private',
        },
        { status: 201 },
      )
    }) as typeof fetch
    expect(await createGitHubApp('a/b', { fetch: fetcher })).toEqual({
      client: { id: 'Iv1.a', secret: 'shh' },
      installUrl: 'https://github.com/apps/my-bots/installations/new',
    })
    expect(asked).toEqual(['https://api.github.com/app-manifests/a%2Fb/conversions'])
  })

  it('fails when GitHub does not know the code', async () => {
    const fetcher = (async () =>
      Response.json({ message: 'Not Found' }, { status: 404 })) as typeof fetch
    await expect(createGitHubApp('old', { fetch: fetcher })).rejects.toBeInstanceOf(
      ConnectionProviderError,
    )
  })
})
