/**
 * The name of every tool `buildTools` can register, so an external tool cannot take one of them.
 * `tests/tool-registry.test.ts` checks it equals every name `buildTools` returns with every tool on.
 */
export const BUILT_TOOL_NAMES: readonly string[] = [
  'read_file',
  'list_dir',
  'view_image',
  'read_pdf',
  'extract_document',
  'github_link_preview',
  'web_fetch',
  'todolist',
  'show_widget',
  'canvas',
  'web_search',
  'git_diff',
  'write_file',
  'edit_file',
  'apply_patch',
  'screenshot_logbook',
  'shell_exec',
  'interactive_shell',
  'write_stdin',
]

/**
 * The tools a `/control` agent holds beyond `buildTools`: `run_code` and `delegate_all` (B-386),
 * the `digest` workflow (B-387), the `triage` pair (B-679), the three schedule tools (B-396), and `delegate`, `question` and
 * the two task tools (B-611). An ACP agent under one of them would fail `Agent.create` on every
 * `/control` turn instead of at start. `tests/tool-registry.test.ts` checks it against what
 * `controlAgentToolOptions` adds.
 */
export const CONTROL_TOOL_NAMES: readonly string[] = [
  'run_code',
  'delegate_all',
  'digest',
  'triage',
  'triage_resume',
  'llm_task',
  'schedule_job',
  'list_scheduled_jobs',
  'cancel_scheduled_job',
  'read_schedule_inbox',
  'delegate',
  'question',
  'task_declare',
  'task_complete',
  // `LOOPCLAW_DEEP_RESEARCH=on` and `LOOPCLAW_KNOWLEDGE=on`.
  'deep_research',
  'knowledge_record_fact',
  'knowledge_record_commitment',
  'knowledge_lookup',
  'knowledge_open_commitments',
  'knowledge_complete_commitment',
  'knowledge_timeline',
  'knowledge_connections',
  'knowledge_record_relationship',
  'knowledge_withdraw',
  'knowledge_merge',
  'knowledge_unmerge',
  'knowledge_ontology',
  'knowledge_recall_pin',
  'knowledge_history',
  // `LOOPCLAW_KNOWLEDGE_RECALL=on` as well.
  'knowledge_search',
  'deep_research_start',
  'deep_research_status',
  'deep_research_result',
  'deep_research_cancel',
  // `LOOPCLAW_SESSION_TOOLS=on`; `session_project` with `LOOPCLAW_PROJECTS` set as well.
  'sessions_create',
  'session_snooze',
  'session_project',
  // `LOOPCLAW_PORTALS` set (OC-147).
  'portal',
  // `LOOPCLAW_AUTOREVIEW=on` (OC-125).
  'autoreview',
]

/**
 * The MCP server names LoopClaw gives its own servers: `browser` with `LOOPCLAW_BROWSER=on` (B-383).
 * An external server under one would replace LoopClaw's in the agent's one server map.
 */
export const BUILT_SERVER_NAMES: readonly string[] = ['browser']
