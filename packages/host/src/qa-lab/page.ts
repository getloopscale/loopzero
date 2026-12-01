/** The QA Lab's page: plain HTML, CSS and JavaScript, loaded from its own origin only. */

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** The lab page. `base` is the lab's path prefix; the script reads it from the body. */
export function labHtml(title: string, base: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<link rel="stylesheet" href="${escape(base)}/app.css">
</head>
<body data-base="${escape(base)}">
<header><h1>${escape(title)}</h1><span id="status">connecting</span></header>
<main>
  <section id="conversations" aria-label="Conversations">
    <h2>Transcript</h2>
    <div id="chats"></div>
    <form id="inject">
      <h3>Inject a message</h3>
      <label>Chat <input name="chatId" required value="lab-chat" pattern="[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}"></label>
      <label>Type <select name="chatType"><option>dm</option><option>group</option><option>thread</option></select></label>
      <label>Sender <input name="senderId" required value="lab-user" pattern="[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}"></label>
      <label class="wide">Text <textarea name="text" required rows="3"></textarea></label>
      <button type="submit">Send</button>
      <output id="inject-result"></output>
    </form>
  </section>
  <section id="scenarios" aria-label="Scenarios">
    <h2>Scenarios</h2>
    <form id="run">
      <div id="scenario-list"><p class="muted">No scenario file is loaded.</p></div>
      <button type="submit" id="run-button">Run selected</button>
    </form>
    <h2>Last run</h2>
    <div id="report"><p class="muted">Nothing has run yet.</p></div>
  </section>
</main>
<script src="${escape(base)}/app.js"></script>
</body>
</html>
`
}

/** The page shown to a browser that is not signed in: pairing by code when the host offers it. */
export function signInHtml(
  title: string,
  base: string,
  pairPath: string | undefined,
  claimPath: string | undefined,
): string {
  const pairing =
    pairPath === undefined || claimPath === undefined
      ? '<p>This lab answers requests that carry the control token as a bearer, or a browser session. Browser pairing is off on this host.</p>'
      : `<p>Ask for a code, then have the owner approve it. The page opens once it is approved.</p>
<button id="pair" data-pair="${escape(pairPath)}" data-claim="${escape(claimPath)}">Get a pairing code</button>
<p id="code" aria-live="polite"></p>`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}: sign in</title>
<link rel="stylesheet" href="${escape(base)}/app.css">
</head>
<body data-base="${escape(base)}" class="sign-in">
<header><h1>${escape(title)}</h1></header>
<main><section>${pairing}</section></main>
<script src="${escape(base)}/sign-in.js"></script>
</body>
</html>
`
}

export const LAB_CSS = `:root{color-scheme:light dark;--bg:#fff;--fg:#111;--muted:#666;--line:#ddd;--bot:#eef4ff;--user:#f4f4f4;--ok:#137333;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#121212;--fg:#eee;--muted:#999;--line:#333;--bot:#1b2638;--user:#222;--ok:#81c995;--bad:#f28b82}}
*{box-sizing:border-box}body{margin:0;font:14px/1.4 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
header{display:flex;gap:12px;align-items:baseline;padding:12px 16px;border-bottom:1px solid var(--line)}h1{font-size:18px;margin:0}
#status,.muted{color:var(--muted)}main{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:16px;padding:16px}
@media (max-width:800px){main{grid-template-columns:1fr}}section{min-width:0}h2{font-size:15px;margin:0 0 8px}
.chat{border:1px solid var(--line);border-radius:6px;margin-bottom:12px}.chat h3{font-size:13px;margin:0;padding:6px 10px;border-bottom:1px solid var(--line)}
.entry{padding:6px 10px;white-space:pre-wrap;word-break:break-word;border-bottom:1px solid var(--line)}.entry:last-child{border-bottom:0}
.entry.inbound{background:var(--user)}.entry.sent,.entry.edited{background:var(--bot)}.entry .meta{display:block;font-size:12px;color:var(--muted)}
form{display:flex;flex-wrap:wrap;gap:8px;align-items:end}form h3{width:100%;margin:8px 0 0;font-size:13px}label{display:flex;flex-direction:column;font-size:12px}
label.wide{flex-basis:100%}textarea,input,select{font:inherit}button{font:inherit;padding:4px 12px}
.pass{color:var(--ok)}.fail{color:var(--bad)}#report details{border:1px solid var(--line);border-radius:6px;padding:6px 10px;margin-bottom:8px}
#scenario-list label{flex-direction:row;gap:6px;align-items:center;width:100%;font-size:14px}#code{font-size:28px;letter-spacing:4px}`

export const LAB_JS = `const base = document.body.dataset.base
const status = document.getElementById('status')
let after = 0
const chats = new Map()
async function api(path, init) {
  const response = await fetch(base + path, { credentials: 'same-origin', ...init })
  const body = response.status === 204 ? undefined : await response.json().catch(() => undefined)
  if (!response.ok) throw new Error((body && (body.message || body.error)) || 'HTTP ' + response.status)
  return body
}
function chatBox(entry) {
  let box = chats.get(entry.chatId)
  if (box === undefined) {
    box = document.createElement('div')
    box.className = 'chat'
    const title = document.createElement('h3')
    title.textContent = entry.chatId + ' (' + entry.chatType + ')'
    box.append(title)
    document.getElementById('chats').prepend(box)
    chats.set(entry.chatId, box)
  }
  return box
}
function render(entry) {
  const row = document.createElement('div')
  row.className = 'entry ' + entry.kind
  const meta = document.createElement('span')
  meta.className = 'meta'
  meta.textContent = '#' + entry.seq + ' ' + entry.kind + ' ' + entry.senderId + ' ' + new Date(entry.at).toLocaleTimeString() + (entry.messageId ? ' ' + entry.messageId : '')
  row.append(meta)
  const text = entry.kind === 'reaction' ? entry.emoji : entry.kind === 'undelivered' ? entry.reason : entry.text
  if (text) row.append(document.createTextNode(text))
  if (entry.attachments) row.append(document.createTextNode(' [' + entry.attachments.map((a) => a.kind + ' ' + a.mediaType + ' ' + a.bytes + ' bytes').join(', ') + ']'))
  chatBox(entry).append(row)
}
async function poll() {
  for (;;) {
    try {
      const page = await api('/api/next?after=' + after + '&timeoutMs=20000')
      for (const entry of page.entries) render(entry)
      after = page.last
      status.textContent = 'live'
    } catch (error) {
      status.textContent = 'disconnected: ' + error.message
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
  }
}
document.getElementById('inject').addEventListener('submit', async (event) => {
  event.preventDefault()
  const form = new FormData(event.target)
  const out = document.getElementById('inject-result')
  try {
    const sent = await api('/api/inbound', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(form)) })
    out.textContent = 'sent #' + sent.seq
    event.target.elements.text.value = ''
  } catch (error) {
    out.textContent = error.message
  }
})
function renderReport(state) {
  const box = document.getElementById('report')
  box.replaceChildren()
  if (state.state === 'running') { box.textContent = 'Running...'; return }
  const report = state.report
  if (report === undefined) { box.textContent = state.error || 'Nothing has run yet.'; return }
  const head = document.createElement('p')
  head.className = report.ok ? 'pass' : 'fail'
  head.textContent = (report.ok ? 'PASS' : 'FAIL') + ': ' + report.passed + ' passed, ' + report.failed + ' failed, ' + report.durationMs + ' ms (run ' + report.runId + ')'
  box.append(head)
  for (const scenario of report.scenarios) {
    const details = document.createElement('details')
    const summary = document.createElement('summary')
    summary.className = scenario.ok ? 'pass' : 'fail'
    summary.textContent = (scenario.ok ? 'PASS ' : 'FAIL ') + scenario.id + (scenario.title ? ': ' + scenario.title : '')
    details.append(summary)
    const list = document.createElement('ol')
    list.start = 0
    for (const step of scenario.steps) {
      const item = document.createElement('li')
      item.className = step.ok ? 'pass' : 'fail'
      item.textContent = step.type + ' ' + (step.ok ? 'ok' : 'failed') + ' (' + step.durationMs + ' ms)' + (step.error ? ': ' + step.error : '') + (step.matched && step.matched.text ? ' -> ' + step.matched.text : '')
      list.append(item)
    }
    details.append(list)
    box.append(details)
  }
}
async function loadScenarios() {
  const listing = await api('/api/scenarios')
  const box = document.getElementById('scenario-list')
  box.replaceChildren()
  if (listing.scenarios.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'muted'
    empty.textContent = listing.error || 'No scenario file is loaded.'
    box.append(empty)
    return
  }
  for (const scenario of listing.scenarios) {
    const label = document.createElement('label')
    const box2 = document.createElement('input')
    box2.type = 'checkbox'
    box2.name = 'scenario'
    box2.value = scenario.id
    box2.checked = true
    label.append(box2, document.createTextNode(scenario.id + (scenario.title ? ': ' + scenario.title : '') + ' (' + scenario.steps + ' steps)'))
    box.append(label)
  }
}
async function watchRun() {
  for (;;) {
    const state = await api('/api/run')
    renderReport(state)
    if (state.state !== 'running') return
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}
document.getElementById('run').addEventListener('submit', async (event) => {
  event.preventDefault()
  const ids = [...document.querySelectorAll('input[name=scenario]:checked')].map((input) => input.value)
  try {
    await api('/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scenarios: ids }) })
    await watchRun()
  } catch (error) {
    document.getElementById('report').textContent = error.message
  }
})
loadScenarios().catch((error) => { document.getElementById('scenario-list').textContent = error.message })
watchRun().catch(() => undefined)
poll()
`

export const SIGN_IN_JS = `const button = document.getElementById('pair')
if (button !== null) {
  button.addEventListener('click', async () => {
    const code = document.getElementById('code')
    button.disabled = true
    const started = await fetch(button.dataset.pair, { method: 'POST', credentials: 'same-origin' })
    const body = await started.json().catch(() => ({}))
    if (!started.ok) { code.textContent = body.message || 'HTTP ' + started.status; button.disabled = false; return }
    code.textContent = body.code
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      const claimed = await fetch(button.dataset.claim, { method: 'POST', credentials: 'same-origin' })
      if (claimed.status === 200) { location.reload(); return }
      if (claimed.status !== 202) { code.textContent = 'The code expired; ask for a new one.'; button.disabled = false; return }
    }
  })
}
`
