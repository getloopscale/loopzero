/**
 * `loopzero-agents/templates` — agent templates (OC-130): a directory with an `AGENT.md` manifest
 * carrying instructions, files, skills, plugins, MCP servers and automations, checked and written
 * into a new, ordinary agent workspace. A subpath: it carries filesystem and YAML code most apps never need.
 */
export { AgentTemplateError, type AgentTemplateErrorReason } from './templates/template-errors.js'
export {
  AGENT_TEMPLATE_MANIFEST,
  AGENT_TEMPLATE_SCHEMA_VERSION,
  parseAgentManifest,
  type AgentTemplateAutomation,
  type AgentTemplateManifest,
  type AgentTemplateMcpServer,
  type ParsedAgentManifest,
} from './templates/template-manifest.js'
export {
  AGENT_TEMPLATE_LIMITS,
  loadAgentTemplate,
  type AgentTemplate,
  type AgentTemplateCopy,
  type AgentTemplateFolder,
} from './templates/load-template.js'
export {
  AGENT_TEMPLATE_RECORD,
  materializeAgentTemplate,
  readAgentTemplateRecord,
  type AgentTemplateRecord,
  type MaterializeAgentTemplateOptions,
  type MaterializedAgent,
} from './templates/materialize-template.js'
export {
  agentTemplateJobId,
  agentTemplateJobs,
  type AgentTemplateJob,
  type AgentTemplateJobsOptions,
  type AgentTemplateRuntime,
} from './templates/template-jobs.js'
