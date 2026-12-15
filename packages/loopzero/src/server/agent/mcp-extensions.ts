/** What an agent module turns on in its MCP server, by named export. */
import { type McpSkillsDeclaration, readMcpSkills } from './mcp-skills.js'
import { type McpTasksOptions, readMcpTasks } from './mcp-tasks.js'

/** The `mcpTasks` and `mcpSkills` exports, as the options of the MCP handlers. */
export function readMcpExtensions(mod: unknown): {
  tasks?: McpTasksOptions
  skills?: McpSkillsDeclaration
} {
  const tasks = readMcpTasks(mod)
  const skills = readMcpSkills(mod)
  return { ...(tasks === undefined ? {} : { tasks }), ...(skills === undefined ? {} : { skills }) }
}
