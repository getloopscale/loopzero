import { AgentBuilder } from 'loopzero-agents'

export const policy = ({ subject }: { subject: { id: string } | null }): boolean =>
  subject?.id === 'ana'

export default AgentBuilder.create().model('openai/stub').system('Answer about payments.').build()
