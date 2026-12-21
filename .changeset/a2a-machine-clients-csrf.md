---
"loopzero": patch
---

The A2A route answers a client of another framework under the default CSRF mode. It asked every request for the `X-LoopZero-Action` header, which an A2A client does not send, so `loopzero start` refused the official `@a2a-js/sdk` client with 403. The CSRF check now applies to requests that carry an `Origin`, a `Sec-Fetch-Site` or a cookie, which a browser adds and a protocol client does not, so a cross-site browser request without the header is still refused. (#180)
