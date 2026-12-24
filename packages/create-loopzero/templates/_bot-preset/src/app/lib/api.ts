/** Call this app's own server. A refusal throws with the sentence the server wrote. */
export async function api<T = unknown>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'X-LoopZero-Action': '1' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) throw new Error(await reasonOf(response))
  return (await response.json()) as T
}

/** Answer a bot's request. Resolves when the bot has finished what it does with the answer. */
export async function answerRequest(id: string, approved: boolean): Promise<void> {
  const response = await fetch(`/api/agents/bot/approve/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-LoopZero-Action': '1' },
    body: JSON.stringify({ approved }),
  })
  if (!response.ok) throw new Error(await reasonOf(response))
  await response.text()
}

async function reasonOf(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: unknown } }
    if (typeof body.error?.message === 'string') return body.error.message
  } catch {
    // Not JSON: a proxy or a crashed server answered. The status is all there is.
  }
  return `The server answered ${response.status}.`
}
