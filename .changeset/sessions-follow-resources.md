---
"loopzero-agents": minor
---

A session can follow something outside the app ([#131](https://github.com/getloopscale/loopzero/issues/131)). `createSignalProvider` in `loopzero-agents/control` keeps who follows what and turns one event into a notification for each session. `githubSignals` gives an agent the tools `github_subscribe_pr` and `github_unsubscribe_pr`, and turns the deliveries of a GitHub webhook into notifications; comments by authors outside its `allowlist` are dropped. `mcpEventSignal` and `mcpNotificationSignal` do the same for the events and notifications of an MCP server. `createPostgresSignalSubscriptionStore` in `loopzero-agents/postgres` shares the subscriptions between replicas. `NotificationCenter.enqueue` records a notification without waiting for its turn, and the `build` of `createSessionStore` gets the session's id.
