---
"loopzero": minor
---

`handleChannelWebhook` answers the endpoint handshake a platform sends as a signed POST. Give it `challenge: { slack: slackChallenge() }` beside the `slack()` validator: once the signature checks out, Slack's `url_verification` gets its challenge back as `text/plain` and `onMessage` does not run. Before, the seam answered `{ ok: true }` and Slack never subscribed the events URL.
