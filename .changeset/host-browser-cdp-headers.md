---
'loopzero-host': minor
---

`loopzero-host/browser` can attach the agent's browser server to a browser behind an authenticated CDP relay. A `BrowserLauncher` may return `headers` beside its endpoint, `SharedBrowser.connect()` resolves to `{ endpoint, headers }`, and `browserMcpServer` takes `cdpHeaders` in shared mode. The headers reach the server through the `LOOPZERO_BROWSER_CDP_HEADERS` environment value (`BROWSER_CDP_HEADERS_ENV`), never an argument; the proxy removes it from the server's environment and writes the headers into the server's private config file. `SharedBrowser` gains a required `connect` member, so a hand-written implementation has to add it.
