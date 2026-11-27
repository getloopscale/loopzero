/**
 * `react/jsx-runtime` with named exports, for `import()`.
 *
 * `loopzero-ui`'s Markdown loads the runtime with `await import('react/jsx-runtime')` and reads
 * `Fragment`, `jsx` and `jsxs` from the result. React ships that module as CommonJS, and a split
 * esbuild bundle gives a dynamically imported CommonJS module a `default` export only, so the three
 * names arrive undefined and Markdown falls back to plain text. A static import keeps the names;
 * `tools/build-web.mjs` points the dynamic import here. Remove both once `loopzero-ui` imports the
 * runtime statically (getloopscale/loopzero-ui#1).
 */
export { Fragment, jsx, jsxs } from 'react/jsx-runtime'
