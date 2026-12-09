---
"loopzero-host": minor
---

`loopzero-host/browser-access` adds one-use sign-in links ([getloopscale/loopzero#60](https://github.com/getloopscale/loopzero/issues/60)). An owner mints a ticket on `POST <admin path>/link` of `browserAccessAdminRoute`, behind the master token, and the first browser to post it to `POST <base>/access/link` gets a paired session cookie. A ticket works once and for five minutes by default, and the store keeps only its SHA-256. `createSignInLinks({ sessions })` builds the store, and `createBrowserAccess` takes it as `signInLinks`. Redeeming shares the per-address sign-in rate limit with the Telegram Mini App.
