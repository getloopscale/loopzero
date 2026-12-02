# OpenClaw capability inventory

**Purpose:** OBJ-6 measures LoopClaw against OpenClaw row by row. This file holds the rows,
so the comparison is against a fixed, cited list.

**Measured 2026-10-04** from a shallow clone of https://github.com/openclaw/openclaw at
`9a7b4dab5f10058df4d5f47857764323572be7c4` (HEAD commit 2026-10-04T06:56:10-07:00),
`package.json` version `2026.9.8`, latest remote tag `v2026.9.8`. MIT, OpenClaw Foundation.
TypeScript on Node `>=24.16.0 <25 || >=26.1.0`, pnpm workspace; native apps in Swift
(macOS/iOS), Kotlin (Android), Tauri/Rust (Linux). 174 directories under `extensions/`
(channels, providers and tools ship as plugins), 50 bundled skills under `skills/`.

**Labels.** *Observed* means the mechanism was read in source at the cited path. *Reported*
means only the repository's own `docs/` (mirrored at docs.openclaw.ai) claims it. Nothing was
run: behaviour is read from code, not exercised.

**Measured again 2026-11-30** from a shallow clone at
`3f488adafb57edf559dd3f814d3bc8911788d067` (2026-11-30 16:14 UTC), `package.json` version
`2026.11.12`. The file lists of the two commits were compared, along with the core tool names and
the "Adds/Lets/Allows" entries of the changelogs from 2026.10.5 to 2026.11.12. Rows OC-117 to OC-161
hold what none of the earlier rows covers: 27 come from files that did not exist at `2026.9.8`,
and 18 were already there and had not been recorded. The changelog was not read in full, so a
capability described only in a fix entry may be missing.

## Rows

| # | Area | Capability | How OpenClaw does it | Evidence | Label |
|---|---|---|---|---|---|
| OC-1 | Channels | WhatsApp | plugin over WhatsApp Web via `baileys` | extensions/whatsapp/openclaw.plugin.json:9 | Observed |
| OC-2 | Channels | Telegram | plugin on `grammy` with throttler; docs list it as core | extensions/telegram/openclaw.plugin.json:5 | Observed |
| OC-3 | Channels | Slack | `@slack/bolt` and web-api: channels, DMs, commands, app events | extensions/slack/openclaw.plugin.json:10 | Observed |
| OC-4 | Channels | Discord | discord-api-types + ws, `@discordjs/voice`, Activities | extensions/discord/openclaw.plugin.json:16 | Observed |
| OC-5 | Channels | Signal | drives the `signal-cli` binary | extensions/signal/src/accounts.ts:242 | Observed |
| OC-6 | Channels | iMessage | `imsg` CLI on a signed-in Mac, remote variant over ssh | extensions/imessage/src/remote-host.ts:12 | Observed |
| OC-7 | Channels | Microsoft Teams | `@microsoft/teams.apps` (Bot Framework) | extensions/msteams/openclaw.plugin.json:15 | Observed |
| OC-8 | Channels | Matrix | `matrix-js-sdk` with E2EE crypto | extensions/matrix/openclaw.plugin.json:14 | Observed |
| OC-9 | Channels | Google Chat | spaces and DMs via google-auth-library | extensions/googlechat/openclaw.plugin.json:8 | Observed |
| OC-10 | Channels | Other official channels | IRC, LINE, Mattermost, Nextcloud Talk, Nostr (NIP-04), Feishu/Lark, Synology Chat, Tlon/Urbit, Twitch, Zalo, Zalo Personal, SMS/MMS (Twilio), ClickClack, Buzz | extensions/*/openclaw.plugin.json | Observed |
| OC-11 | Channels | Out-of-repo channels | WeChat, WeCom, Yuanbao, Zalo ClawBot; QQ Bot doc only | docs/channels/wechat.md, docs/channels/qqbot.md | Reported |
| OC-12 | Channels | WebChat / Control UI | browser chat served by the gateway over WS | src/gateway/server/connection.ts:435 | Observed |
| OC-13 | Channels | Agent to agent (A2A v1.0) | A2A channel with peer auth, discovery, task delivery | extensions/a2a/openclaw.plugin.json:5 | Observed |
| OC-14 | Channels | Reef (claw-to-claw, E2EE) | relay with @noble crypto and instance "friendships" | extensions/reef/openclaw.plugin.json:15 | Observed |
| OC-15 | Channels | Telephony | calls through Twilio, Telnyx, Plivo | extensions/voice-call/openclaw.plugin.json:9 | Observed |
| OC-16 | Channels | Joining meetings | Google Meet, Teams and Zoom as a Chrome guest, Slack huddles, FaceTime (experimental) | extensions/{google-meet,teams-meetings,zoom-meetings,slack-huddles,facetime} | Observed |
| OC-17 | Channels | E-mail trigger | watches IMAP inboxes, dispatches to an isolated session with a restricted reader agent | extensions/imap/index.ts:14 | Observed |
| OC-18 | Channel security | DM policy | `pairing` (default), `allowlist`, `open`, `disabled` | src/channels/plugins/dm-access.ts:6 | Observed |
| OC-19 | Channel security | Sender pairing | 1h TTL code approved with `openclaw pairing approve` | src/pairing/pairing-store.ts:26 | Observed |
| OC-20 | Groups | Group activation | `mention` or `always`, `/activation`, `requireMention`, `groupPolicy`, `groupAllowFrom` | src/config/sessions/types.ts:521 | Observed |
| OC-21 | Groups | Broadcast groups | bounded agent threads across several channels | docs/channels/broadcast-groups.md | Reported |
| OC-22 | Gateway | Local control plane | one process, WS + HTTP, default port 18789 | src/config/paths.ts:297 | Observed |
| OC-23 | Gateway | Safe bind by default | `bind` defaults to `loopback` | src/gateway/net.ts:256 | Observed |
| OC-24 | Gateway | Remote access | Tailscale serve/funnel, SSH tunnel, trusted-proxy auth | src/config/types.gateway.ts:71 | Observed |
| OC-25 | Gateway | LAN discovery | Bonjour/mDNS announcement | extensions/bonjour/openclaw.plugin.json | Observed |
| OC-26 | Gateway | OpenAI-compatible HTTP API | `/v1/chat/completions`, `/v1/responses`, `/v1/models` | src/gateway/openai-http.ts:502 | Observed |
| OC-27 | Gateway | Tool invocation over HTTP | `/tools/invoke` route | src/gateway/tools-invoke-http.ts:28 | Observed |
| OC-28 | Gateway | Multiple gateways per host | profile, port and service label per gateway | docs/gateway/multiple-gateways.md | Reported |
| OC-29 | Gateway | Team / multi-user deploy | shared gateway, Cloudflare Access, GitHub identity, roles, `users` CLI | src/cli/users-cli.ts:42 | Observed |
| OC-30 | Install | Installer and npm | `install.sh` / `install.ps1` provision Node; `npm i -g openclaw` | README.md:26-42 | Reported |
| OC-31 | Install | Onboarding wizard | `openclaw onboard --install-daemon` checks model, creates workspace, configures gateway | src/commands/onboard.ts:2 | Observed |
| OC-32 | Install | OS daemon | launchd, systemd `--user`, Windows schtasks | src/daemon/systemd-install.ts:526 | Observed |
| OC-33 | Install | Containers and PaaS | Dockerfile, docker-compose, fly.toml, render.yaml; Podman, Kubernetes, Nix docs | Dockerfile:30 | Observed (Docker), Reported (rest) |
| OC-34 | Install | Update channels | `stable`, `extended-stable`, `beta`, `dev`; `openclaw update` | src/infra/update-channels.ts:8 | Observed |
| OC-35 | Install | Migration from other agents | imports Claude Code/Desktop and Hermes: instructions, MCP, skills, memories | extensions/migrate-claude, extensions/migrate-hermes | Observed |
| OC-36 | Platforms | OS support | macOS, Linux, Windows (native/WSL2), ChromeOS; iOS and Android nodes | docs/platforms/index.md:14-27 | Reported |
| OC-37 | Apps | macOS menu bar app | NSStatusItem, wake word via SwabbleKit | apps/macos/Sources/OpenClaw/StatusMenuController.swift:22 | Observed |
| OC-38 | Apps | iOS node | Talk over WebRTC realtime, Watch app, Share Extension, widget | apps/ios/Sources/Voice/TalkRealtimeWebRTCSession.swift:507 | Observed |
| OC-39 | Apps | Android node | pairing, chat, voice, device commands | apps/android/app | Observed (dir), Reported (features) |
| OC-40 | Apps | Linux companion, Windows hub | Tauri app; Windows hub lives in another repo | apps/linux/src-tauri | Observed (Linux), Reported (Windows) |
| OC-41 | Apps | TUI | terminal UI, attached to the gateway or embedded | src/tui/tui.ts:3 | Observed |
| OC-42 | Nodes | Device commands | `camera.snap`, `screen.record`, `location.get`, `system.notify`, `system.run` via `node.invoke` | src/agents/tools/nodes-tool-commands.ts:18 | Observed |
| OC-43 | Nodes | File transfer between nodes | base64 over `node.invoke` | extensions/file-transfer/openclaw.plugin.json | Observed |
| OC-44 | Models | Providers | about 70 provider pages: Anthropic, OpenAI, Google, Bedrock, Vertex, Azure, OpenRouter, Groq, Mistral, DeepSeek, xAI, Qwen, Moonshot and more | docs/providers/ (73 files) | Observed |
| OC-45 | Models | Local and self-hosted | Ollama, llama.cpp, LM Studio, vLLM, SGLang, LiteLLM, Apple FM | extensions/{ollama,llama-cpp,lmstudio,vllm,sglang,litellm,apple-fm} | Observed |
| OC-46 | Models | Subscription auth, external harnesses | OAuth auth profiles; Claude CLI, Codex app-server, Copilot, OpenAI Agents API | src/agents/auth-profiles/repair.ts:47 | Observed |
| OC-47 | Models | Failover | `runWithModelFallback` with fallback list, cooldown, API key rotation | src/agents/model-fallback-runner.ts:136 | Observed |
| OC-48 | Models | Thinking levels | off to ultra; `/think`, `/reasoning`, `/fast` | src/auto-reply/thinking.shared.ts:13-22 | Observed |
| OC-49 | Runtime | Streaming and chunking | Markdown-aware chunker (code, tables); per-channel preview streaming | src/agents/embedded-agent-block-chunker.ts:2 | Observed |
| OC-50 | Runtime | Session scope | `dmScope`: main, per-peer, per-channel-peer, per-account-channel-peer; isolated groups | src/config/types.base.ts:31 | Observed |
| OC-51 | Runtime | Session storage | SQLite per agent, JSONL export | src/config/sessions/session-accessor.sqlite-archive-store.ts:221 | Observed |
| OC-52 | Runtime | Session reset and queueing | `session.reset.idleMinutes`; steer, followup, collect queues; `/new`, `/reset`, `/steer` | src/auto-reply/reply/queue/settings.ts:34 | Observed |
| OC-53 | Context | Compaction | staged summarisation, `/compact [instructions]` | src/agents/compaction.ts:269 | Observed |
| OC-54 | Context | Pruning | `contextPruning` trims old tool results | src/config/types.agent-defaults.ts:25 | Observed |
| OC-55 | Context | Persona and workspace files | SOUL.md, USER.md, HEARTBEAT.md, IDENTITY.md, AGENTS.md injected into the prompt | src/config/zod-schema.agent-defaults-base.ts:19-22 | Observed |
| OC-56 | Memory | Built-in memory | MEMORY.md indexed in SQLite with FTS/BM25 and `sqlite-vec`, hybrid search; `memory_search`, `memory_get` | extensions/memory-core/index.ts:220 | Observed |
| OC-57 | Memory | Alternative backends | LanceDB auto-capture and recall, Active Memory, Dreaming consolidation, Obsidian memory-wiki, Honcho | extensions/memory-lancedb/index.ts:35 | Observed (Honcho Reported) |
| OC-58 | Tools | Files and shell | read, write, edit, ls, apply_patch, exec, process (background, send-keys) | src/agents/core-tool-factory-descriptors.ts:15-21 | Observed |
| OC-59 | Tools | Core tool catalogue | about 60 tools: message, nodes, sessions_*, subagents, web_search/fetch, pdf, view_image, tts, ask_user, computer, secrets, goals, structured_output | src/agents/core-tool-factory-descriptors.ts:14-77 | Observed |
| OC-60 | Tools | Browser | dedicated Chrome via CDP, profiles, Chrome extension, Chrome MCP | extensions/browser/plugin-registration.ts:321 | Observed |
| OC-61 | Tools | Canvas and widgets | `canvas` tool, macOS-hosted widget panels, `show_widget` | extensions/canvas/src/tool-schema.ts:25 | Observed |
| OC-62 | Tools | Computer use | `computer` tool on gateway and nodes; experimental CUA driver | src/agents/tools/computer-tool.ts:187 | Observed |
| OC-63 | Tools | Web search | Brave, DuckDuckGo, Exa, Firecrawl, Perplexity, SearXNG, Tavily and more; readability `web_fetch` | extensions/{brave,duckduckgo,exa,firecrawl,searxng,tavily} | Observed |
| OC-64 | Tools | Media generation | `image_generate`, `video_generate`, `music_generate` | src/agents/tools/image-generate-tool.ts:283 | Observed |
| OC-65 | Tools | Code Mode and Swarm | QuickJS/WASM sandboxed JS orchestrating tools; `agents_wait` fan-out | extensions/code-mode-quickjs/index.ts:4 | Observed |
| OC-66 | Tools | Typed workflows | Lobster pipelines with resumable approvals; JSON-only `llm-task` | extensions/lobster/index.ts:2 | Observed |
| OC-67 | Tools | MCP | stdio/HTTP MCP client with OAuth; its own tools served as an MCP server | src/agents/mcp-oauth.ts, src/mcp/openclaw-tools-serve.ts:30 | Observed |
| OC-68 | Tools | ACP | Agent Client Protocol runtime (acpx), `/acp` | src/acp/translator.prompt-stream.ts:4 | Observed |
| OC-69 | Tools | Other utilities | diff viewer, document extraction, GitHub link preview, output compaction, workboard, screenshot logbook | extensions/{diffs,document-extract,github,tokenjuice,workboard,logbook} | Observed |
| OC-70 | Skills | Format and precedence | SKILL.md with seven precedence levels | docs/tools/skills.md:34-50 | Observed |
| OC-71 | Skills | Binary gating | `metadata.requires.bins` hides a skill whose dependency is missing | src/skills/discovery/bins.ts:8 | Observed |
| OC-72 | Skills | ClawHub registry | installs from clawhub.ai | src/skills/discovery/status.types.ts:2 | Observed |
| OC-73 | Skills | Agent-authored skills | `skill_workshop` tool and `/learn` turn work and corrections into a skill | src/agents/tools/skill-workshop-tool.ts:160 | Observed |
| OC-74 | Skills | Bundled skills | 50, including 1password, apple-notes, github, notion, obsidian, spotify, tmux, weather, whisper | skills/ | Observed |
| OC-75 | Plugins | Plugin SDK and manifest | `openclaw.plugin.json`, plugin-sdk, `openclaw plugins install` | src/plugins/installed-plugin-index-record-reader.ts:78 | Observed |
| OC-76 | Sandbox | Modes | `sandbox.mode` off (default), non-main, all; session/agent/shared scope; workspace none/ro/rw | src/agents/sandbox/types.ts:81 | Observed |
| OC-77 | Sandbox | Backends | Docker (default), Podman, remote SSH, OpenShell, Crabbox, Windows MXC; noVNC observer | src/agents/sandbox/config.ts:234 | Observed |
| OC-78 | Permissions | Exec approval | security deny/allowlist/full, ask off/on-miss/always, `exec-approvals.json`, model auto-reviewer | src/infra/exec-approvals-core.ts:12 | Observed |
| OC-79 | Permissions | Elevated mode and tool profiles | `/elevated` runs outside the sandbox; minimal, coding, messaging, full profiles; per-sender allow/deny | src/config/types.tools.ts:121 | Observed |
| OC-80 | Guardrails | Loop detection | `tools.loopDetection` for argument churn and no progress | src/agents/tool-loop-detection.ts | Observed |
| OC-81 | Multi-agent | Routing | bindings per channel, account and peer to isolated agents with their own workspace | src/config/types.agents.ts:9 | Observed |
| OC-82 | Multi-agent | Subagents and agent to agent | `sessions_spawn`, `sessions_send`, `sessions_list/history/search/yield`, `subagents`, `agents_list` | src/agents/tools/sessions-spawn-tool.ts:341 | Observed |
| OC-83 | Multi-agent | Cloud workers and worktrees | dispatches a turn to a disposable machine; managed git worktrees | src/config/types.cloud-workers.ts:1 | Observed |
| OC-84 | Automation | Cron | `croner` scheduler; `automations` tool; delivery by announce or webhook; `/loop` | src/cron/schedule.ts:4 | Observed |
| OC-85 | Automation | Heartbeat | periodic runner driven by HEARTBEAT.md; `heartbeat_respond` tool | src/infra/heartbeat-runner.ts | Observed |
| OC-86 | Automation | Webhooks and Gmail | `/hooks` route with mappings; Gmail Pub/Sub at `/gmail-pubsub` | src/gateway/hooks.ts:35 | Observed |
| OC-87 | Automation | Internal hooks, goals, standing orders | lifecycle and command hooks; per-session goals with token budget; standing authority | src/hooks/, docs/tools/goal.md | Observed (hooks), Reported (rest) |
| OC-88 | Security | Untrusted external content | wraps external content in `EXTERNAL_UNTRUSTED_CONTENT` | src/security/external-content.ts:37 | Observed |
| OC-89 | Security | Audit | `openclaw security audit` with fix | src/security/audit.ts:1086 | Observed |
| OC-90 | Security | Secrets | SecretRef over env, 1Password broker with SQLite audit, HashiCorp Vault; `secrets` tool | src/agents/tools/secrets-tool.ts:11 | Observed |
| OC-91 | Security | Device pairing | setup code and node approval | extensions/device-pair | Observed |
| OC-92 | Security | Incognito session | content kept out of logs, diagnostics and previews | docs/concepts/session.md:137 | Reported |
| OC-93 | Ops | Config | `~/.openclaw/openclaw.json` (JSON5, `$include`), `OPENCLAW_CONFIG_PATH` | src/config/paths.ts:141 | Observed |
| OC-94 | Ops | Hot reload | `gateway.reload.mode` hybrid (default) or off, debounced | src/gateway/config-reload-settings.ts:8 | Observed |
| OC-95 | Ops | Doctor, status, health | `openclaw doctor` with migration and repair, `status`, `health`, `/status` | src/commands/doctor.ts | Observed |
| OC-96 | Ops | Logs | `openclaw logs` tail over RPC with file and journal fallback; redaction | src/logging/redact.ts:1 | Observed |
| OC-97 | Ops | Usage and cost | `/usage off/tokens/full/cost`, per-provider usage, `costUsd` in events | src/infra/provider-usage.ts:1 | Observed |
| OC-98 | Ops | Telemetry | OTel metrics, traces and logs; Prometheus; opt-in anonymous telemetry | extensions/diagnostics-otel | Observed |
| OC-99 | Ops | Backup | `openclaw backup` local and offsite with SQLite snapshots | src/commands/backup.ts:1 | Observed |
| OC-100 | Voice | Talk mode | continuous conversation, local STT/TTS or realtime voice | src/talk/ | Observed |
| OC-101 | Voice | Wake word | gateway-wide wake words synced across nodes; Swabble on macOS | src/infra/voicewake.ts | Observed |
| OC-102 | Voice | TTS | `tts` tool and `/tts`; ElevenLabs, Azure, Inworld, Fish Audio, Edge, local CLI | src/agents/tools/tts-tool.ts:40 | Observed |
| OC-103 | Media | STT and transcription | inbound audio transcription (whisper-cli, Deepgram, OpenAI-compatible); realtime over WS | src/media-understanding/audio-transcription-runner.ts:2 | Observed |
| OC-104 | Media | Media understanding | image, audio, video, PDF and link understanding injected into context | src/link-understanding/apply.ts:1 | Observed |
| OC-105 | Chat UX | Slash commands | /help /status /model /think /reasoning /fast /elevated /compact /new /reset /stop /usage /tts /config /mcp /plugins /skill /learn /loop /goal /steer /export /approve /allowlist /acp and more | src/auto-reply/commands-registry.shared.ts:103-613 | Observed |
| OC-106 | Chat UX | Typing and reactions | `typingMode`, per-channel `ackReaction` | src/config/zod-schema.core.ts:434 | Observed |
| OC-116 | Tools | MCP relay | a hosted relay that lets ChatGPT, Claude or Codex reach an instance's tools as an MCP connector | added 2026-11-12 (#1638), not in the 2026-10-04 clone; see apps/loopclaw/README.md | Reported |
| OC-117 | Channels | X / Twitter channel | turns mentions of the bot account into conversations and posts the answer as a public reply, with an author allowlist and media (image, GIF, MP4) | extensions/x/openclaw.plugin.json:11, docs/channels/x.md | Observed |
| OC-118 | Models | Decision models | `decisionModel` role and `decision_evaluate` tool that return typed answers (boolean, choice, score); new providers Celeris, Fastino, Levanto, Liquid AI, Nace, Rerank, SubQ; TypeSafe and local ONNX already existed | docs/concepts/decision-models.md, src/agents/tools/decision-tool-schema.ts, extensions/levanto/openclaw.plugin.json:16 | Observed |
| OC-119 | Models | New model providers | Abliteration, Bifrost, Particle, Requesty and oMLX (local embeddings on Apple Silicon) as plugins; new pages for Poolside, Neon, Llama, Google AI Ultra, Google Vertex and Liquid Inference | extensions/{abliteration,bifrost,particle,requesty,omlx}/openclaw.plugin.json, docs/providers/poolside.md | Observed |
| OC-120 | Runtime | Muse Code runtime | external plugin that runs turns of `meta/*` models through the Muse Code CLI (`muse serve`, MSP protocol) | docs/plugins/muse.md, extensions/muse/openclaw.plugin.json | Observed |
| OC-121 | Memory | Knowledge | memory provider with a typed Markdown vault (people, organizations, projects, decisions, commitments), an evidence excerpt per claim, Git checkpoints, Scribes, explorer and Timeline in the Control UI; 41 `knowledge_*` tools (the manifest lists each twice; counted on 2026-12-02) | extensions/knowledge/openclaw.plugin.json:3, docs/plugins/knowledge.md, docs/plugins/knowledge/scribes.md | Observed |
| OC-122 | Tools | Deep Research | `deep_research` tool that plans sub-questions, searches and reads sources, checks verbatim citations and reports gaps; portable mode or Google managed research | extensions/deep-research/openclaw.plugin.json:9, docs/tools/deep-research.md | Observed |
| OC-123 | Guardrails | Advisor | reviews work in progress with the session's own model and injects a short correction when the agent repeats a mistake or drifts from the request | extensions/advisor/openclaw.plugin.json, docs/plugins/reference/advisor.md | Observed |
| OC-124 | Multi-agent | Agent Guidance | shares instruction files across chosen agents, injected into the prompt without editing `AGENTS.md` or `SOUL.md` | extensions/agent-guidance/openclaw.plugin.json, docs/plugins/agent-guidance.md | Observed |
| OC-125 | Tools | Auto Review | optional `autoreview` tool that reviews repository changes inside the session sandbox | extensions/autoreview/openclaw.plugin.json:2, docs/tools/autoreview.md | Observed |
| OC-126 | Automation | MCP Events | subscribes to events from remote MCP servers (OpenAI webhook profile, MCP protocol `2026-07-28`) and fires existing automations through a signed webhook | extensions/mcp-events/openclaw.plugin.json:43, docs/automation/mcp-events.md | Observed |
| OC-127 | Gateway | OpenClaw ID (identity-based remote access) | private tunnel (iroh binding) to reach the instance without SSH, with invites, members, a guest role with sandboxed tools, a recovery kit and `openclaw id rebind/unlink` | extensions/openclaw-id-access/openclaw.plugin.json:4, docs/cli/id.md, crates/openclaw-iroh-node/Cargo.toml:4, packages/openclaw-id-protocol | Observed |
| OC-128 | Nodes | Node join by invite | `openclaw node join` enrolls a headless node with an OpenClaw ID invite and a six-digit code, without LAN, Tailscale or token | src/cli/node-cli/register.ts:51 | Observed |
| OC-129 | Security | Browser pairing by code | the Control UI shows a code and the owner approves it with `openclaw pair ABCD-EFGH`, without pasting the gateway token | docs/cli/pair.md, src/cli/pair-cli.ts | Observed |
| OC-130 | Multi-agent | Agent templates | portable package (`CLAW.md`) with instructions, files, skills, plugins, MCP and automations; `openclaw templates` creates a regular agent from it; catalog in the Control UI and through ClawHub | docs/cli/templates.md, src/cli/templates-cli.ts, docs/concepts/agents-and-templates.md | Observed |
| OC-131 | Gateway | PostgreSQL backend | PostgreSQL 16 to 19 as an alternative to SQLite for five storage families, with migration, backup and text and vector search | docs/gateway/postgresql.md, docs/reference/database-engines.md | Reported |
| OC-132 | Install | Standalone build | single executable built with Bun and a `runtime/` directory next to it; JIT, bytecode and experimental AOT modes, with runtime profiles | docs/install/standalone.md, docs/concepts/runtime-profiles.md | Reported |
| OC-133 | Install | Jetson and Boat host guides | setup of NVIDIA Jetson (Linux ARM64) and use of Boat VMs as host or as worker via Crabbox | docs/install/jetson.md, docs/install/boat.md | Reported |
| OC-134 | Runtime | Local inference on the worker | cloud worker turns that call the model on the worker's own host; variant with credentials brokered by OpenShell | docs/gateway/cloud-workers/native-inference.md, docs/gateway/openshell-workers.md | Reported |
| OC-135 | Chat UX | Fork a conversation with `/fork` | `/fork [title]` in chat creates an independent session from the current conversation | src/auto-reply/reply/commands-fork.ts:70 | Observed |
| OC-136 | Multi-agent | `sessions_create` tool | the agent opens an independent session, with no child supervision, instead of using `sessions_spawn` | src/agents/tools/sessions-create-tool.ts:19, docs/concepts/session-tool.md | Observed |
| OC-137 | Chat UX | Session snooze | `snoozedUntil` removes the session from the active list until a given time; the agent can snooze its own session | docs/concepts/session-tool.md:267, src/agents/tools/sessions-tool-snooze.ts | Observed |
| OC-138 | Tools | `session_project` | the agent moves the conversation into a registered project, which then works in a managed checkout with its own branch | src/agents/tools/session-project-tool.ts:52, docs/tools/session-project.md | Observed |
| OC-139 | Skills | On-demand skill search and read | `skills_search` and `skills_read` find and read installed skills left out of the prompt directory | src/agents/tools/installed-skill-tools.ts:98 | Observed |
| OC-140 | Skills | Personal skill library | `skill_library` creates and revises skills in each person's library, when the run owner grants that capability | src/agents/tools/skill-library-tool.ts:15 | Observed |
| OC-141 | Tools | Agent GitHub tools | `github_read` and `github_search` in the GitHub plugin, which in 2026.9.8 only did link previews | extensions/github/index.ts:73, extensions/github/index.ts:103 | Observed |
| OC-142 | Models | Recommended model list | global, ordered list of suggested models, hand-curated and used in onboarding and in the picker | scripts/lib/recommended-models.json, docs/concepts/recommended-models.md | Observed |
| OC-143 | Skills | New creative skills | `create-blobster` (deterministic SVG/PNG avatars), `create-template` and `creative-project` (branding, poster and illustration workflow) | skills/create-blobster/SKILL.md, skills/create-template/SKILL.md, skills/creative-project/SKILL.md | Observed |
| OC-144 | Chat UX | Side questions with `/btw` | `/btw` (alias `/side`) asks a quick question about the session without writing it to history, including over WhatsApp, Telegram and Discord | src/auto-reply/commands-registry.shared.ts:265, docs/tools/btw.md | Observed |
| OC-145 | Tools | Tool Search | `tool_search`, `tool_describe` and `dispatch_action` hide large tool catalogs behind search and call | src/agents/tool-search-directory.ts, docs/tools/tool-search.md | Observed |
| OC-146 | Tools | Progress card | `progress_card` keeps a step plan and a note per session, read back after reconnect | src/agents/tools/progress-card-tool.ts:32, docs/tools/progress-card.md | Observed |
| OC-147 | Tools | Portals | exposes a dev server on the host or on a worker to the operator's browser, with HTTP and WebSocket proxy | src/agents/tools/portal-tool.ts:62, docs/gateway/portals.md | Observed |
| OC-148 | Gateway | Beam | receives sanitized snapshots of coding sessions through `POST /api/v1/beam/sessions` and shows them in a catalog for the team | docs/plugins/beam.md:15, extensions/beam | Observed |
| OC-149 | Gateway | Session Share and public links | publishes chosen sessions, read-only, to another gateway through a paired node, with a per-person filter and a public transcript link | docs/plugins/session-share.md, extensions/session-share | Observed |
| OC-150 | Automation | Team Reports | daily, weekly and monthly activity reports on GitHub and Discord with a model-written summary | extensions/team-reports/openclaw.plugin.json, docs/plugins/reference/team-reports.md | Observed |
| OC-151 | Security | Visitor Access | grants time-limited visitor access through an e-mail policy in Cloudflare Access, with a note and instructions in the invite | extensions/visitor-access/openclaw.plugin.json, docs/plugins/reference/visitor-access.md | Observed |
| OC-152 | Plugins | Client geolocation | resolves the client IP to an approximate city with a cached local database | extensions/geolocation/openclaw.plugin.json, docs/plugins/reference/geolocation.md | Observed |
| OC-153 | Channels | Control UI as a Telegram Mini App | `/controlui` opens the panel inside Telegram as a WebApp | docs/channels/telegram/mini-app.md | Reported |
| OC-154 | Gateway | `openclaw infer` CLI | headless command for inference by family (model, image, audio, tts, video, web, embedding) with stable JSON output | docs/cli/infer.md | Reported |
| OC-155 | Ops | System agent and Custodian skills | versioned operational playbooks (`add-model-provider`, `configure-channel`, `diagnose-gateway` and others) visible only to the configured system agent | custodian-skills/, docs/tools/custodian-skills.md | Observed |
| OC-156 | Tools | Hugging Face Hub tools | besides inference, optional tools for Hub models, datasets, Spaces and papers | extensions/huggingface/openclaw.plugin.json, docs/plugins/reference/huggingface.md | Observed |
| OC-157 | Sandbox | Remote Python execution on xAI | `code_execution` runs Python analysis in a sandbox on xAI servers, billed per call | extensions/xai/openclaw.plugin.json:243, docs/tools/code-execution.md | Observed |
| OC-158 | Plugins | `oc://` addressing | `openclaw path` CLI to address workspace files by `oc://` URI | extensions/oc-path/openclaw.plugin.json, docs/plugins/reference/oc-path.md | Observed |
| OC-159 | Channels | Raft channel | channel for "wake" bridges from the Raft CLI | extensions/raft/openclaw.plugin.json, docs/plugins/reference/raft.md | Observed |
| OC-160 | Gateway | Admin HTTP RPC | HTTP endpoint for administrative gateway RPC | extensions/admin-http-rpc, docs/plugins/reference/admin-http-rpc.md | Observed |
| OC-161 | Ops | QA Lab and synthetic channel | plugin with a private debugging UI and a scenario runner, plus a synthetic channel for tests | extensions/qa-lab/openclaw.plugin.json, extensions/qa-channel/openclaw.plugin.json | Observed |

## Not verified

- The release date of `2026.9.8`: the changelog carries none and the shallow clone has no tag history.
- A Homebrew install: not found in `docs/install/index.md`, so it is not claimed.
- The Windows hub, which lives in `openclaw/openclaw-windows-node` and was not read.
- Doc-only rows: WeChat, WeCom, Yuanbao, Zalo ClawBot, QQ Bot, Honcho, broadcast groups, incognito.
- Behaviour: whether every inbound path really wraps `EXTERNAL_UNTRUSTED_CONTENT`, how precise `/usage cost` is, and real cron concurrency.
- The provider count of about 70 counts files in `docs/providers/`; some pages cover speech or media rather than an LLM.
