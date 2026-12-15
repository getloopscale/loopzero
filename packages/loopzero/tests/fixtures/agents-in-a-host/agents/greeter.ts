import { AgentBuilder } from 'loopzero-agents'

export const policy = 'public'

export default AgentBuilder.create().model('openai/stub').system('Greet whoever writes.').build()
