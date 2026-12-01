/** The page of the web chat: one HTML shell, one stylesheet and one script, with nothing to build. */

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

export function pageHtml(title: string): string {
  const safe = escapeHtml(title)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safe}</title>
<link rel="stylesheet" href="app.css">
</head>
<body>
<header><h1>${safe}</h1><button id="new" type="button">New chat</button></header>
<main id="log" aria-live="polite"></main>
<form id="ask">
<label class="hidden" for="message">Message</label>
<textarea id="message" rows="1" placeholder="Write a message" required></textarea>
<button id="send" type="submit">Send</button>
</form>
<dialog id="gate">
<form method="dialog" id="gate-form">
<label for="token">Access token</label>
<input id="token" type="password" autocomplete="off" required>
<p id="gate-note"></p>
<button type="submit">Open</button>
</form>
</dialog>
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
html, body { height: 100%; }
body {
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
#gate-note { margin: 0; min-height: 1.5em; color: var(--muted); font-size: 0.875rem; }
.hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
`

export const PAGE_JS = `const log = document.getElementById('log')
const ask = document.getElementById('ask')
const message = document.getElementById('message')
const send = document.getElementById('send')
const gate = document.getElementById('gate')
const gateNote = document.getElementById('gate-note')
const tokenInput = document.getElementById('token')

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

function askForToken(note) {
  gateNote.textContent = note
  tokenInput.value = ''
  if (!gate.open) gate.showModal()
}

document.getElementById('gate-form').addEventListener('submit', () => {
  token = tokenInput.value.trim()
  store('token', token)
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
  if (token === null || token === '') return askForToken('')
  message.value = ''
  send.disabled = true
  turn('person', text)
  const answer = turn('assistant', '')
  try {
    const response = await fetch('chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ message: text, chatId }),
    })
    if (response.status === 401) {
      token = null
      store('token', null)
      answer.remove()
      message.value = text
      askForToken('That token was refused.')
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

if (token === null || token === '') askForToken('')
else message.focus()
`
