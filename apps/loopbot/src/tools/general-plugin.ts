import type { Plugin } from '@getloopscale/loopzero-sdk'

/** The `general` kind of the SDK's `Plugin` union: the one that has `register`. */
export type GeneralPlugin = Extract<Plugin, { kind: 'general' }>
