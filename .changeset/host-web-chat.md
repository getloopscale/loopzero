---
'loopzero-host': minor
---

`loopzero-host/web-chat` exports `createWebChat`: a chat page a process serves by itself, with no bundle to build. It takes a bearer token and a `reply` function, streams the answer as text, and answers on loopback unless told otherwise.
