---
"loopzero": patch
---

`loopzero doctor` checks the key of the provider each agent's model names, and fails naming the agent and the variable when it is missing. With only `ANTHROPIC_API_KEY` set it used to pass a scaffold whose agent runs on `openrouter/…`. Its advice no longer mentions `loopzero auth login`, a command the CLI does not have, and an unknown subcommand now exits 1 with a message instead of exiting 0 in silence. (#63, #65)
