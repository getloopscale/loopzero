---
"loopzero": patch
"loopzero-agents": patch
---

In development (`NODE_ENV=development`, which `loopzero dev` sets), an agent with no usable provider credential answers with the name of the variable to set, and the `HttpTransport` error carries the server's message, so the chat page shows it. Production keeps the generic text. (#64)
