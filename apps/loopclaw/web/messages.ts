import type { Catalogues } from 'loopzero-ui'

/**
 * The page's own labels, beside the kit's (`settings.label`, `language.label`). English is the
 * source; a key missing from another language falls back to it.
 */
export const WEBCHAT_MESSAGES: Catalogues = {
  en: {
    'conversation.new': 'New conversation',
    'conversations.title': 'Conversations',
    'agent.title': 'Agent',
    'agent.online': 'Online',
    'channels.title': 'Channels',
    'channels.thisPage': 'this page',
    'schedules.title': 'Schedules',
    'schedules.none': 'Nothing scheduled. Ask the agent to do something every morning.',
    'empty.title': 'What can I do for you?',
    'empty.lede': 'Ask in your own words. The conversation stays on your server.',
    'empty.request1': 'Plan my week from what I tell you next',
    'empty.request2': 'Draft a reply I can paste into a chat',
    'empty.request3': 'Summarize a long text I paste here',
    'activity.one': 'Used 1 tool',
    'activity.many': 'Used {count} tools',
    'live.working': 'Working on it',
    'gate.lede': 'Your assistant, on your server. Paste the WebChat token to open it.',
    'gate.token': 'WebChat token',
    'gate.open': 'Open chat',
    'gate.note': 'The token is the value of LOOPCLAW_WEBCHAT_TOKEN. It stays in this tab.',
  },
  sv: {
    'conversation.new': 'Ny konversation',
    'conversations.title': 'Konversationer',
    'agent.title': 'Agent',
    'agent.online': 'Online',
    'channels.title': 'Kanaler',
    'channels.thisPage': 'den här sidan',
    'schedules.title': 'Scheman',
    'schedules.none': 'Inget schemalagt. Be agenten göra något varje morgon.',
    'empty.title': 'Vad kan jag göra för dig?',
    'empty.lede': 'Fråga med egna ord. Konversationen stannar på din server.',
    'empty.request1': 'Planera min vecka utifrån det jag berättar härnäst',
    'empty.request2': 'Skriv ett svar som jag kan klistra in i en chatt',
    'empty.request3': 'Sammanfatta en lång text som jag klistrar in här',
    'activity.one': 'Använde 1 verktyg',
    'activity.many': 'Använde {count} verktyg',
    'live.working': 'Arbetar på det',
    'gate.lede': 'Din assistent, på din server. Klistra in WebChat-token för att öppna den.',
    'gate.token': 'WebChat-token',
    'gate.open': 'Öppna chatten',
    'gate.note': 'Token är värdet av LOOPCLAW_WEBCHAT_TOKEN. Den stannar i den här fliken.',
  },
}
