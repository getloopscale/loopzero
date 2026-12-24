import { defineDaemon } from 'loopzero/server/daemon'

import { startTelegram } from '../bots/telegram.js'

/** Keeps the bots that have a Telegram token listening while the app runs. */
export default defineDaemon('telegram', { start: () => startTelegram() })
