import { botOnScreen } from '../bots/agent.js'

/**
 * Anyone who can open this app can talk to its bots. That is right on your own computer. Before
 * you put it on the internet, add a login and check the owner here and in every file under
 * `server/routes`: https://github.com/getloopscale/loopzero#readme
 */
export const policy = 'public'

export default botOnScreen
