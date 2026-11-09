/**
 * M29 (ADR-0041) — `createCodeMode` and its types. A pass-through, not a copy (B-386): the module
 * lives in `@getloopscale/loopzero-agents/code-mode`, where an app that depends on `@getloopscale/loopzero-agents` alone reaches
 * it, and every name `loopzero/server/agent` exported is still exported from here.
 *
 * The isolation boundary stays injected; `node:vm` is NOT a security boundary. The vetted
 * QuickJS-WASM sandbox is `@getloopscale/loopzero-agents/code-mode-quickjs`.
 */
export {
  CodeModePermissionDeniedError,
  createCodeMode,
  type CodeModeApi,
  type CodeModeConfig,
  type CodeModePermission,
  type CodeModeTool,
  type Sandbox,
} from '@getloopscale/loopzero-agents/code-mode'
