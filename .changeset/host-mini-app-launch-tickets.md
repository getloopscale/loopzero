---
"loopzero-host": minor
---

`loopzero-host/browser-access`: one-use launch tickets for a Telegram Mini App button. `createMiniAppLaunchTickets()` issues a ticket bound to a numeric Telegram user id that lasts five minutes, kept only as its SHA-256; `miniAppLaunchUrl(url, ticket)` puts it in the URL fragment. `createTelegramMiniAppSignIn({ launchTickets })` and the sign-in route accept an optional `launchTicket` and, when one is sent, sign in only if it is spent for the user the `initData` names, refusing it as `launch_ticket_unknown`, `launch_ticket_expired` or `launch_ticket_wrong_user` (401). The ticket is checked after the `initData` verifies, so a forged request spends nobody's ticket. The Mini App boot script sends the fragment's ticket with the `initData`; a page opened from the menu button carries none and signs in as before.
