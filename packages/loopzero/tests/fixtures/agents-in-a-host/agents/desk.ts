import { AgentBuilder } from 'loopzero-agents'

export const policy = ({ subject }: { subject: { id: string } | null }): boolean => subject !== null

export const mcp = true
export const mcpOAuth = { authorizationServers: ['https://login.example.com'] }
export const mcpServerCard = { name: 'com.example/desk', description: 'Answers the desk.' }

export default AgentBuilder.create().model('openai/stub').system('Answer the desk.').build()
