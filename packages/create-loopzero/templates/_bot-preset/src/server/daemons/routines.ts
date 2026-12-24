import { defineDaemon } from 'loopzero/server/daemon'

import { startRoutines } from '../bots/routines.js'

/** Keeps the routines on time while the app is open, in `dev` and in `start`. */
export default defineDaemon('routines', { start: () => startRoutines() })
