/** The page of the web chat: one HTML shell, one stylesheet and one script, with nothing to build. */

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

/** The page's markup inside `<body>`, before its script: shared by the page and the Mini App shell. */
export function pageBody(title: string): string {
  const safe = escapeHtml(title)
  return `<header><h1>${safe}</h1><button id="new" type="button">New chat</button></header>
<main id="log" aria-live="polite"></main>
<form id="ask">
<label class="hidden" for="message">Message</label>
<textarea id="message" rows="1" placeholder="Write a message" required></textarea>
<button id="send" type="submit">Send</button>
</form>
<dialog id="gate">
<section id="pair" hidden>
<p>Approve this browser from a chat you own, or from the command line, with this code:</p>
<p id="pair-code" aria-live="polite"></p>
<p id="pair-note"></p>
<button id="pair-again" type="button" hidden>New code</button>
</section>
<form method="dialog" id="gate-form">
<label for="token">Access token</label>
<input id="token" type="password" autocomplete="off" required>
<p id="gate-note"></p>
<button type="submit">Open</button>
</form>
</dialog>`
}

export function pageHtml(title: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="app.css">
</head>
<body>
${pageBody(title)}
<script type="module" src="app.js"></script>
</body>
</html>
`
}

export const PAGE_CSS = `:root {
  color-scheme: light dark;
  --background: #f4f3ef;
  --card: #fbfaf7;
  --text: #16191a;
  --muted: #5d6466;
  --border: #dcdad3;
  --accent: #c4e34f;
  --accent-text: #111415;
}
@media (prefers-color-scheme: dark) {
  :root {
    --background: #111415;
    --card: #181c1d;
    --text: #e7e6e0;
    --muted: #9aa1a3;
    --border: #2a3032;
  }
}
* { box-sizing: border-box; }
html { height: 100%; }
body {
  /* Inside a Telegram Mini App the boot script sets the stable viewport height. */
  height: var(--loopzero-viewport-height, 100%);
  margin: 0;
  display: flex;
  flex-direction: column;
  background: var(--background);
  color: var(--text);
  font: 16px/1.5 "Hanken Grotesk", system-ui, sans-serif;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}
h1 { margin: 0; font-size: 1rem; font-weight: 600; }
main {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
}
.turn {
  align-self: flex-start;
  max-width: 85%;
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--card);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.turn.person { align-self: flex-end; background: var(--accent); color: var(--accent-text); border-color: var(--accent); }
.turn.failed { color: var(--muted); font-style: italic; }
#ask {
  display: flex;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
}
textarea, input {
  flex: 1;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card);
  color: var(--text);
  font: inherit;
  resize: none;
}
button {
  padding: 10px 16px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
#send, #gate button { background: var(--accent); color: var(--accent-text); border-color: var(--accent); font-weight: 600; }
button:disabled { opacity: 0.5; cursor: default; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
dialog { border: 1px solid var(--border); border-radius: 12px; background: var(--card); color: var(--text); width: min(360px, 90vw); }
dialog::backdrop { background: rgb(0 0 0 / 0.5); }
#gate-form { display: flex; flex-direction: column; gap: 10px; }
#gate-note, #pair-note { margin: 0; min-height: 1.5em; color: var(--muted); font-size: 0.875rem; }
#pair { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
#pair[hidden], #pair-again[hidden] { display: none; }
#pair p { margin: 0; }
#pair-code { font: 600 1.5rem/1.2 ui-monospace, monospace; letter-spacing: 0.08em; }
#loopzero-mini-app-status { margin: 0; padding: 0 16px; color: var(--muted); }
.hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
`

export const PAGE_JS = `const log = document.getElementById('log')
const ask = document.getElementById('ask')
const message = document.getElementById('message')
const send = document.getElementById('send')
const gate = document.getElementById('gate')
const gateNote = document.getElementById('gate-note')
const tokenInput = document.getElementById('token')
const pair = document.getElementById('pair')
const pairCode = document.getElementById('pair-code')
const pairNote = document.getElementById('pair-note')
const pairAgain = document.getElementById('pair-again')

const stored = (key) => {
  try { return sessionStorage.getItem(key) } catch { return null }
}
const store = (key, value) => {
  try { value === null ? sessionStorage.removeItem(key) : sessionStorage.setItem(key, value) } catch { /* the tab keeps it in memory */ }
}

// A link may carry the token after the #, which a browser never sends to a server.
let token = new URLSearchParams(location.hash.slice(1)).get('token') ?? stored('token')
if (location.hash !== '') history.replaceState(null, '', location.pathname)
if (token !== null) store('token', token)
// Set once the server says this browser holds a session cookie (paired, or a Telegram Mini App).
let sessionHeld = false
let polling = null

const newChatId = () => crypto.randomUUID()
let chatId = stored('chat') ?? newChatId()
store('chat', chatId)

function turn(kind, text) {
  const node = document.createElement('div')
  node.className = 'turn ' + kind
  node.textContent = text
  log.append(node)
  node.scrollIntoView({ block: 'end' })
  return node
}

const hasAccess = () => (token !== null && token !== '') || sessionHeld

function stopPairing() {
  if (polling !== null) clearInterval(polling)
  polling = null
}

function admitted() {
  stopPairing()
  pair.hidden = true
  if (gate.open) gate.close()
  message.focus()
}

async function claim() {
  const response = await fetch('access/pair/claim', { method: 'POST' })
  if (response.status === 200) {
    sessionHeld = true
    admitted()
  } else if (response.status !== 202) {
    stopPairing()
    pairCode.textContent = ''
    pairNote.textContent = 'The code expired. Ask for a new one.'
    pairAgain.hidden = false
  }
}

async function startPairing() {
  stopPairing()
  pairAgain.hidden = true
  const response = await fetch('access/pair', { method: 'POST' })
  if (response.status === 404) return
  pair.hidden = false
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    pairCode.textContent = ''
    pairNote.textContent = body.message || 'No code could be issued (' + response.status + ').'
    pairAgain.hidden = false
    return
  }
  const { code } = await response.json()
  pairCode.textContent = code
  pairNote.textContent = 'Waiting for approval. Approve only a code you asked for yourself.'
  polling = setInterval(() => { claim().catch(() => undefined) }, 2000)
}

function askForAccess(note) {
  gateNote.textContent = note
  tokenInput.value = ''
  if (!gate.open) gate.showModal()
  if (polling === null) startPairing().catch(() => { pairNote.textContent = 'The server could not be reached.' })
}

pairAgain.addEventListener('click', () => {
  startPairing().catch(() => { pairNote.textContent = 'The server could not be reached.' })
})

document.getElementById('gate-form').addEventListener('submit', () => {
  token = tokenInput.value.trim()
  store('token', token)
  stopPairing()
  fetch('access/pair', { method: 'DELETE' }).catch(() => undefined)
  message.focus()
})

document.getElementById('new').addEventListener('click', () => {
  chatId = newChatId()
  store('chat', chatId)
  log.replaceChildren()
  message.focus()
})

message.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    ask.requestSubmit()
  }
})

ask.addEventListener('submit', async (event) => {
  event.preventDefault()
  const text = message.value.trim()
  if (text === '') return
  if (!hasAccess()) return askForAccess('')
  message.value = ''
  send.disabled = true
  turn('person', text)
  const answer = turn('assistant', '')
  try {
    const headers = { 'content-type': 'application/json' }
    if (token !== null && token !== '') headers.authorization = 'Bearer ' + token
    const response = await fetch('chat', {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: text, chatId }),
    })
    if (response.status === 401) {
      const revoked = token === null || token === ''
      token = null
      sessionHeld = false
      store('token', null)
      answer.remove()
      message.value = text
      askForAccess(revoked ? 'This browser has no access any more.' : 'That token was refused.')
      return
    }
    if (!response.ok || response.body === null) {
      answer.classList.add('failed')
      answer.textContent = (await response.text()) || 'The request failed (' + response.status + ').'
      return
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      answer.textContent += decoder.decode(value, { stream: true })
      answer.scrollIntoView({ block: 'end' })
    }
    if (answer.textContent === '') {
      answer.classList.add('failed')
      answer.textContent = 'The assistant sent no answer.'
    }
  } catch {
    answer.classList.add('failed')
    answer.textContent += (answer.textContent === '' ? '' : ' ') + 'The connection was lost.'
  } finally {
    send.disabled = false
    message.focus()
  }
})

async function boot() {
  if (hasAccess()) return message.focus()
  const held = await fetch('access/session').catch(() => null)
  if (held !== null && held.ok) {
    sessionHeld = true
    return message.focus()
  }
  askForAccess('')
}

boot()
`
