/** Symbol.for metadata keys for agent decorators — cross-module safe with SWC loader. */

export const AGENT_CONFIG = Symbol.for('loopzero:agents:config')
export const AGENT_MAIN_LOOP = Symbol.for('loopzero:agents:main-loop')
export const TOOLBOX_CONFIG = Symbol.for('loopzero:agents:toolbox')
export const TOOL_CONFIG = Symbol.for('loopzero:agents:tool')
export const TOOL_METHODS = Symbol.for('loopzero:agents:tool-methods')
